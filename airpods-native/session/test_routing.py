import unittest
from unittest.mock import Mock, patch
from routing import Routing, request

HEADER = bytes([4,0,4,0])
PEER = bytes([7,8,9,10,11,12])


def string(value):
    return bytes([64+len(value)]) + value


def relay(payload):
    body = bytes([1])+payload
    return HEADER+bytes([17,0])+PEER+len(body).to_bytes(2,'little')+body


class Reports(unittest.TestCase):
    def setUp(self):
        self.route = Routing('01:02:03:04:05:06')
        self.hosts = HEADER+bytes([46,0,0,0,2])+self.route.local+bytes([2,0])+PEER+bytes([2,0])
        self.source = HEADER+bytes([14,0])+PEER[::-1]+bytes([2])
        self.payload = bytes([226])+string(b'audioRoutingSetOwnershipToFalse')+bytes([1])+string(b'reason')+string(b'RoutedToBluetooth')

    def test_two_hosts(self):
        self.assertEqual(self.route.parse(self.hosts),'two hosts')
        self.assertEqual(self.route.parse(self.source),'remote playback')
        self.assertEqual(self.route.parse(relay(self.payload)),'route request')

    def test_alone_only_when_nobody_else_is_listed(self):
        only = HEADER+bytes([46,0,0,0,1])+self.route.local+bytes([2,0])
        other_connecting = HEADER+bytes([46,0,0,0,2])+self.route.local+bytes([2,0])+PEER+bytes([1,0])
        for frame, alone in ((only, True), (other_connecting, False), (self.hosts, False)):
            self.route.parse(frame)
            self.assertIs(self.route.alone, alone)
        self.route.parse(only)
        self.route.reset()
        self.assertFalse(self.route.alone)

    def test_single_host_ignored(self):
        self.route.parse(self.hosts[:-2]+bytes([1,0]))
        self.assertIsNone(self.route.peer)
        self.assertEqual(self.route.parse(relay(self.payload)),'other relay')

    def test_malformed(self):
        for length in range(len(self.payload)):
            self.assertFalse(request(self.payload[:length]))
        self.assertFalse(request(self.payload+b'x'))
        self.assertIsNone(self.route.parse(relay(self.payload)[:-1]))

    def test_ack(self):
        self.assertEqual(self.route.parse(HEADER+bytes([9,0,6,1,0,0,0])),'local ownership')
        self.assertIsNone(self.route.parse(HEADER+bytes([9,0,6,0,0,0,1])))
        self.assertTrue(self.route.owns)

    @patch('routing.time.monotonic',return_value=100)
    def test_fresh_and_deduplicated(self, clock):
        bus = Mock()
        bus.call.return_value = (True,)
        self.route.parse(self.hosts)
        self.route.parse(self.source)
        self.route.command(bus,True)
        self.route.command(bus,True)
        clock.return_value=122
        self.route.command(bus,True)
        bus.call.assert_called_once()

    @patch('routing.time.monotonic',return_value=100)
    def test_repeated_snapshots(self, clock):
        r=self.route
        self.assertFalse(r.remote_started(r.parse(self.source)))
        self.assertTrue(r.remote_started(r.parse(self.hosts)))
        for t in (115,130,145):
            clock.return_value=t
            self.assertFalse(r.remote_started(r.parse(self.source)))
            self.assertFalse(r.remote_started(r.parse(self.hosts)))
            self.assertTrue(r.ready(t))
        r.parse(self.source[:-1]+bytes([0]))
        self.assertTrue(r.remote_started(r.parse(self.source)))

    def test_peer_replacement(self):
        r=self.route
        r.parse(self.hosts)
        r.parse(self.source)
        r.parse(self.hosts.replace(PEER,bytes([20]*6)))
        self.assertIsNone(r.source)
        self.assertFalse(r.remote_started('two hosts'))

    @patch('routing.time.monotonic',return_value=100)
    def test_old_source_cannot_start(self,clock):
        r=self.route
        r.parse(self.source)
        clock.return_value=108
        self.assertFalse(r.remote_started(r.parse(self.hosts)))

    def test_call_guard(self):
        self.route.parse(self.hosts)
        self.route.parse(self.source[:-1]+bytes([1]))
        bus=Mock()
        self.route.command(bus,True)
        bus.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
