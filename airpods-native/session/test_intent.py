"""Offline regression cases for the proposed local-media intent guard."""
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

import intent_game
import session as m


class RolePolicy(unittest.TestCase):
    @staticmethod
    def row(role, serial="55", index=0):
        properties = {"object.serial": serial}
        if role is not None:
            properties["media.role"] = role
        return {"index": index, "properties": properties}

    def test_explicit_audio_video_game_roles(self):
        for raw, expected in (("music", "music"), ("Music", "music"),
                              ("video", "video"), ("movie", "video"),
                              ("Game", "game")):
            with self.subTest(role=raw):
                row = self.row(raw)
                self.assertEqual(intent_game.unmanaged_role(row), expected)
                self.assertEqual(intent_game.unmanaged_key(row, "123"),
                                 ("stream", "55", "123", expected))

    def test_notifications_system_unknown_and_call_roles_are_not_intent(self):
        for role in (None, "", "event", "notification", "system", "unknown",
                     "phone", "communication", "call", "voice", "voip", "voicechat"):
            with self.subTest(role=role):
                row = self.row(role)
                self.assertIsNone(intent_game.unmanaged_role(row))
                self.assertIsNone(intent_game.unmanaged_key(row, "123"))

    def test_stream_without_stable_identity_or_trusted_pid_is_rejected(self):
        for serial in (None, "", "0", "-1", "not-a-serial"):
            with self.subTest(serial=serial):
                self.assertIsNone(intent_game.unmanaged_key(self.row("music", serial), "123"))
        for index in (None, -1, "not-an-index"):
            with self.subTest(index=index):
                self.assertIsNone(intent_game.unmanaged_key(self.row("video", index=index), "123"))
        for pid in (None, "", "0", "-1", "not-a-pid"):
            with self.subTest(pid=pid):
                self.assertIsNone(intent_game.unmanaged_key(self.row("game"), pid))

    def test_stream_key_is_specific_to_serial_owner_and_role(self):
        row = self.row("music")
        key = intent_game.unmanaged_key(row, "123")
        self.assertNotEqual(key, intent_game.unmanaged_key(self.row("music", "56"), "123"))
        self.assertNotEqual(key, intent_game.unmanaged_key(row, "124"))
        self.assertNotEqual(key, intent_game.unmanaged_key(self.row("game"), "123"))

class IntentIntegration(unittest.TestCase):
    """Exercise the actual candidate selection + edge confirmation, not a stub."""
    TARGET = m.media.Target("org.mpris.MediaPlayer2.ytm_rs", ":1.9", "Playing", True, True)

    def setUp(self):
        self.s = m.Session.__new__(m.Session)
        self.s.other_output_chosen = lambda: False
        s = self.s
        self.rows = {"sinks": [{"index": 1, "name": "speaker", "state": "RUNNING"},
                               {"index": 2, "name": "other-output", "state": "RUNNING"},
                               {"index": 3, "name": "bluez_output.FIXTURE.1", "state": "RUNNING"}],
                     "sink-inputs": [], "sources": [], "source-outputs": []}
        self.graph = []
        self.targets = []
        self.metadata = {"mpris:trackid": "/track/1", "xesam:title": "Test audio"}
        s.intent_previous = None
        s.pending_player = None
        s.mpris_seen = {}
        s.mpris_play_edges = {}
        s.playing = None
        s.release_time = None
        s.phone_busy = s.voice = False
        s.ring = s.interrupted = s.paused = None
        s.case = m.CaseOpen()
        s.routing = Mock()
        s.routing.last_playing = None
        s.bus = Mock()
        s.bus.call.return_value = (123,)
        s.bus.owner.return_value = self.TARGET.owner
        s.bus.prop.side_effect = lambda _owner, key: (
            self.metadata if key == "Metadata" else
            self.targets[0].state if self.targets else "Paused")
        s.players = Mock(side_effect=lambda: list(self.targets))
        s.pair = Mock(return_value=(False, False))
        s.device = "fake-selected-pair"
        s.tag = "FIXTURE"
        s.system = Mock()
        s.call = Mock()
        s.scan = Mock()
        s.transfer_stream = Mock(return_value=True)
        s.connect_player = Mock()
        s.route = Mock(return_value={"index": 1, "name": "speaker", "state": "RUNNING"})
        self.clock = self.start_patch(m.time, "monotonic", return_value=10.0)
        self.start_patch(m.GLib, "timeout_add")
        self.start_patch(m.GLib, "idle_add")
        self.start_patch(m.Gio, "bus_get_sync", side_effect=AssertionError("real bus forbidden"))
        self.nodes_mock = self.start_patch(m, "nodes", side_effect=lambda kind: self.rows.get(kind, []))
        self.audio_mock = self.start_patch(m, "audio", return_value="speaker")
        self.start_patch(m, "notify")
        self.start_patch(m.media, "list_targets", side_effect=lambda *args: list(self.targets))
        self.apply = self.start_patch(m.media, "apply")
        self.graph_mock = self.start_patch(m.subprocess, "check_output", side_effect=self.graph_dump)
        self.start_patch(m.subprocess, "Popen", side_effect=AssertionError("real process forbidden"))
        self.start_patch(m.subprocess, "run", side_effect=AssertionError("real process forbidden"))

    def start_patch(self, obj, name, **kwargs):
        handle = patch.object(obj, name, **kwargs)
        result = handle.start()
        self.addCleanup(handle.stop)
        return result

    def graph_dump(self, argv, **kwargs):
        if argv not in (["pw-dump"], ( "pw-dump", )):
            raise AssertionError("unexpected external command")
        return m.json.dumps(self.graph).encode("utf-8")

    def add_stream(self, role="music", *, serial="42", index=7, client="7",
                   pid=123, trusted_pid=123, sink=None, corked=False, muted=False,
                   node_state="running", graph_serial=None, graph_role=None):
        props = {"object.serial": serial, "client.id": client,
                 "application.process.id": str(pid)}
        if role is not None:
            props["media.role"] = role
        if sink is None:
            sink = 3 if self.s.pair.return_value == (True, True) else 1
        row = {"index": index, "sink": sink, "corked": corked, "mute": muted,
               "properties": props}
        self.rows["sink-inputs"].append(row)
        node_props = {**props, "object.serial": graph_serial or serial,
                      "media.class": "Stream/Output/Audio"}
        if graph_role is not None:
            node_props["media.role"] = graph_role
        self.graph.extend([
            {"id": int(client), "type": "PipeWire:Interface:Client",
             "info": {"props": {"pipewire.sec.pid": trusted_pid}}},
            {"id": index + 100, "type": "PipeWire:Interface:Node",
             "info": {"state": node_state, "props": node_props}},
        ])
        return row

    def reset_observation(self):
        self.rows["sink-inputs"].clear()
        self.rows["sources"].clear()
        self.rows["source-outputs"].clear()
        self.graph.clear()
        self.targets.clear()
        self.metadata = {"mpris:trackid": "/track/1", "xesam:title": "Test audio"}
        self.s.intent_previous = self.s.pending_player = self.s.playing = None
        self.s.mpris_seen = {}
        self.s.mpris_play_edges = {}
        self.s.phone_busy = self.s.voice = False
        self.s.transfer_stream.reset_mock()
        self.s.connect_player.reset_mock()
        self.s.call.reset_mock()
        self.apply.reset_mock()

    def step(self, now):
        self.clock.return_value = now
        self.s.last_advert = (now, (True, 5))
        self.s.takeover(now)

    def baseline(self):
        self.step(10.0)

    def hold(self):
        for now in (10.4, 10.55, 10.8, 11.2):
            self.step(now)

    def no_claim(self):
        self.s.transfer_stream.assert_not_called()
        self.s.connect_player.assert_not_called()
        self.s.call.assert_not_called()
        self.apply.assert_not_called()

    def test_fresh_explicit_unmanaged_media_and_game(self):
        for role in ("music", "video", "game"):
            with self.subTest(role=role):
                self.reset_observation()
                self.baseline()
                row = self.add_stream(role)
                self.hold()
                self.assertEqual(self.s.transfer_stream.call_count, 1)
                self.assertIs(self.s.transfer_stream.call_args.args[0], row)
                self.s.call.assert_not_called()

    def test_fresh_explicit_music_video_mpris_are_not_ytm_only(self):
        for role in ("music", "video"):
            with self.subTest(role=role):
                self.reset_observation()
                self.baseline()
                self.targets.append(m.media.Target("org.mpris.MediaPlayer2.other", ":1.9", "Playing", True, True))
                row = self.add_stream(role)
                self.hold()
                self.assertEqual(self.s.transfer_stream.call_count, 1)
                self.assertIs(self.s.transfer_stream.call_args.args[0], row)

    def prepare_dual_hosts(self):
        self.s.pair.return_value = (True, True)
        self.s.routing.ready.return_value = True
        self.s.routing.local = b"local"
        self.s.routing.peer = b"remote"
        self.s.routing.source = (self.s.routing.peer, 2)
        self.s.routing.command.reset_mock()

    def dual_step(self, now):
        self.clock.return_value = now
        self.s.local_play_edge()

    def test_dual_host_fresh_music_video_request_once(self):
        for role in ("music", "video"):
            with self.subTest(role=role):
                self.reset_observation()
                self.prepare_dual_hosts()
                self.dual_step(10.0)
                self.targets.append(m.media.Target("org.mpris.MediaPlayer2.other", ":1.9", "Playing", True, True))
                self.add_stream(role)
                for t in (10.4, 10.55, 10.8, 11.2):
                    self.dual_step(t)
                self.s.routing.command.assert_called_once_with(self.s.bus, True)
                self.no_claim()

    def test_connected_tick_keeps_pending_until_second_observation(self):
        self.prepare_dual_hosts()
        s = self.s
        s.proximity = Mock()
        s.proximity.poll.return_value = None
        s.last_tick = None
        s.codec_checked = True
        s.status = Mock(return_value={"managed_provider": {"state": "managed"}})
        s.process = Mock()
        s.routing.host_time = s.routing.source_time = 10.0
        with patch.object(m.time, "clock_gettime", side_effect=lambda _: self.clock.return_value):
            self.clock.return_value = 10.0
            self.assertTrue(s.tick())
            self.targets.append(self.TARGET)
            self.add_stream("music")
            self.clock.return_value = 10.4
            self.assertTrue(s.tick())
            self.assertIsNotNone(s.pending_player)
            s.routing.command.assert_not_called()
            self.clock.return_value = 10.55
            self.assertTrue(s.tick())
            self.clock.return_value = 10.8
            self.assertTrue(s.tick())
            s.routing.command.assert_called_once_with(s.bus, True)
            self.assertIsNone(s.pending_player)
            self.no_claim()

    def test_dp_default_verified_actual_airpods_stream_current_media_and_wear_pause(self):
        self.prepare_dual_hosts()
        self.targets.append(self.TARGET)
        self.add_stream("music")
        self.graph_mock.reset_mock()
        self.nodes_mock.reset_mock()
        self.assertEqual(self.s.current_media()[0], self.TARGET)
        self.assertEqual(self.graph_mock.call_count, 1)
        self.assertEqual(self.nodes_mock.call_args_list.count(unittest.mock.call("sink-inputs")), 1)
        self.assertEqual(self.nodes_mock.call_args_list.count(unittest.mock.call("sinks")), 1)
        self.s.previous = 2
        self.s.wear(1)
        self.apply.assert_called_once_with(self.s.bus, "pause", self.TARGET.name, self.TARGET.owner)
        self.assertFalse(any(c.args[0] in ("set-default-sink", "move-sink-input") for c in self.audio_mock.call_args_list))
        self.s.transfer_stream.assert_not_called()

    def test_dp_default_existing_airpods_call_guard_still_works(self):
        self.prepare_dual_hosts()
        self.targets.append(self.TARGET)
        self.add_stream("music")
        self.s.ring = 10.0
        self.s.last_advert = (10.0, (True, 7))
        self.clock.return_value = 10.5
        self.apply.side_effect = lambda *args: self.targets.clear()
        self.s.incoming(10.5)
        self.apply.assert_called_once_with(self.s.bus, "pause", self.TARGET.name, self.TARGET.owner)
        self.s.call.assert_called_once_with(self.s.device, m.DEVICE, "Disconnect", 12000)
        self.assertFalse(any(c.args[0] in ("set-default-sink", "move-sink-input") for c in self.audio_mock.call_args_list))

    def test_already_local_dual_host_does_not_send_redundant_request(self):
        self.prepare_dual_hosts()
        self.s.routing.source = (self.s.routing.local, 2)
        self.dual_step(10.0)
        self.targets.append(self.TARGET)
        self.add_stream("music")
        for t in (10.4, 10.55, 10.8, 11.2):
            self.dual_step(t)
        self.s.routing.command.assert_not_called()
        self.no_claim()

    def test_dual_host_call_notifications_and_old_stream_block_request(self):
        for scenario in ("call", "notification", "old"):
            with self.subTest(scenario=scenario):
                self.reset_observation()
                self.prepare_dual_hosts()
                if scenario != "old":
                    self.dual_step(10.0)
                self.targets.append(self.TARGET)
                self.add_stream("notification" if scenario == "notification" else "music")
                if scenario == "call":
                    self.dual_step(10.3)
                    self.s.phone_busy = True
                for t in (10.4, 10.55, 10.8, 11.2):
                    self.dual_step(t)
                self.s.routing.command.assert_not_called()
                self.no_claim()

    def test_fresh_roleless_ytm_verified_pulse_proxy_stream(self):
        self.targets.append(m.media.Target(self.TARGET.name, self.TARGET.owner, "Paused", True, True))
        self.baseline()
        self.targets[:] = [self.TARGET]
        row = self.add_stream(None, pid=123, trusted_pid=4873)
        row["properties"].update({"client.api": "pipewire-pulse", "pulse.server.type": "unix"})
        self.graph[0]["info"]["props"].update({"client.api": "pipewire-pulse",
            "pulse.server.type": "unix", "application.process.id": "123"})
        self.graph[1]["info"]["props"].update({"client.api": "pipewire-pulse", "pulse.server.type": "unix"})
        proc = FakeProc()
        with patch.object(m, "Path", side_effect=proc.path), patch.object(m.os, "getuid", return_value=1000):
            self.hold()
        self.assertEqual(self.s.transfer_stream.call_count, 1)
        self.assertIs(self.s.transfer_stream.call_args.args[0], row)

    def test_fresh_mpris_absent_role_with_exact_verified_pid(self):
        self.targets.append(m.media.Target(self.TARGET.name, self.TARGET.owner, "Paused", True, True))
        self.baseline()
        self.targets[:] = [self.TARGET]
        row = self.add_stream(None)
        self.hold()
        self.assertEqual(self.s.transfer_stream.call_count, 1)
        self.assertIs(self.s.transfer_stream.call_args.args[0], row)
        self.s.connect_player.assert_not_called()
        self.apply.assert_not_called()

    def test_arbitrary_roleless_mpris_is_not_the_ytm_exception(self):
        self.targets.append(m.media.Target("org.mpris.MediaPlayer2.other", ":1.9", "Paused", True, True))
        self.baseline()
        self.targets[:] = [m.media.Target("org.mpris.MediaPlayer2.other", ":1.9", "Playing", True, True)]
        self.add_stream(None)
        self.hold()
        self.no_claim()

    def test_roleless_ytm_stale_playing_without_new_play_edge_rejected(self):
        self.targets.append(self.TARGET)
        self.baseline()
        self.add_stream(None)
        self.hold()
        self.no_claim()

    def test_mpris_playing_without_stream_cannot_connect(self):
        self.baseline()
        self.targets.append(self.TARGET)
        self.hold()
        self.no_claim()

    def test_mpris_unproven_or_wrong_pid_not_unmanaged_fallback(self):
        for kwargs in ({"pid": 456, "trusted_pid": 456},
                       {"pid": 123, "trusted_pid": 456},
                       {"pid": 123, "trusted_pid": None}):
            with self.subTest(kwargs=kwargs):
                self.reset_observation()
                self.baseline()
                self.targets.append(self.TARGET)
                self.add_stream("music", **kwargs)
                self.hold()
                self.no_claim()

    def test_mpris_missing_metadata_cannot_connect(self):
        for metadata in ({}, {"mpris:trackid": "/track/1"},
                         {"mpris:trackid": "/", "xesam:title": "Test audio"},
                         {"mpris:trackid": "/org/mpris/MediaPlayer2/TrackList/NoTrack", "xesam:title": "Test audio"},
                         {"mpris:trackid": "/track/1", "xesam:title": ""}):
            with self.subTest(metadata=metadata):
                self.reset_observation()
                self.targets.append(m.media.Target(self.TARGET.name, self.TARGET.owner, "Paused", True, True))
                self.baseline()
                self.targets[:] = [self.TARGET]
                self.metadata = metadata
                self.add_stream(None)
                self.hold()
                self.no_claim()

    def test_notifications_system_alert_and_unknown_roles_rejected(self):
        for role in ("event", "notification", "system", "alert", "unknown"):
            for with_mpris in (False, True):
                with self.subTest(role=role, mpris=with_mpris):
                    self.reset_observation()
                    self.baseline()
                    if with_mpris:
                        self.targets.append(self.TARGET)
                    self.add_stream(role)
                    self.hold()
                    self.no_claim()

    def test_explicit_graph_system_roles_override_roleless_exception(self):
        for role in ("event", "notification", "system", "alert", "unknown"):
            with self.subTest(graph_role=role):
                self.reset_observation()
                self.targets.append(m.media.Target(self.TARGET.name, self.TARGET.owner, "Paused", True, True))
                self.baseline()
                self.targets[:] = [self.TARGET]
                self.add_stream(None, graph_role=role)
                self.hold()
                self.no_claim()

    def test_unmanaged_missing_role_rejected(self):
        self.baseline()
        self.add_stream(None)
        self.hold()
        self.no_claim()

    def test_muted_corked_stale_or_wrong_output_rejected(self):
        for kwargs in ({"muted": True}, {"corked": True},
                       {"node_state": "idle"}, {"graph_serial": "999"},
                       {"sink": 2}):
            with self.subTest(kwargs=kwargs):
                self.reset_observation()
                self.baseline()
                self.targets.append(self.TARGET)
                self.add_stream("music", **kwargs)
                self.hold()
                self.no_claim()

    def test_two_active_streams_rejected_even_with_mpris(self):
        self.baseline()
        self.targets.append(self.TARGET)
        self.add_stream("music")
        self.add_stream("video", serial="43", index=8, client="8",
                        pid=456, trusted_pid=456)
        self.hold()
        self.no_claim()

    def test_already_playing_at_start_does_not_create_intent(self):
        for with_mpris in (False, True):
            with self.subTest(mpris=with_mpris):
                self.reset_observation()
                if with_mpris:
                    self.targets.append(self.TARGET)
                self.add_stream("music")
                for t in (10.0, 10.4, 10.8, 11.2):
                    self.step(t)
                self.no_claim()

    def test_call_lock_cancels_pending_and_does_not_replay_old_stream(self):
        self.baseline()
        self.add_stream("music")
        self.step(10.4)
        self.s.phone_busy = True
        self.step(10.6)
        self.step(11.0)
        self.s.phone_busy = False
        self.step(11.2)
        self.step(11.6)
        self.no_claim()

    def test_local_running_microphone_blocks_automatic_claim(self):
        self.baseline()
        self.add_stream("music")
        self.rows["sources"].append({"state": "RUNNING", "name": "mic"})
        self.hold()
        self.no_claim()

class FakeProc:
    def __init__(self, processes=None, installed_uid=0, installed_mode=0o755,
                 installed_target="/usr/bin/pipewire-pulse", comms=None):
        self.processes = ({4873: (1000, "/usr/bin/pipewire-pulse"),
                           123: (1000, "/usr/bin/mock-player")}
                          if processes is None else processes)
        self.installed_uid = installed_uid
        self.installed_mode = installed_mode
        self.installed_target = installed_target
        self.comms = {4873: "pipewire-pulse"} if comms is None else comms

    def path(self, name):
        fixture = self

        class PathPart:
            def __init__(self, text):
                self.text = text
            def __truediv__(self, part):
                return PathPart(self.text.rstrip("/") + "/" + str(part))
            def __eq__(self, other):
                return getattr(other, "text", None) == self.text
            @property
            def name(self):
                return self.text.rsplit("/", 1)[-1]
            def resolve(self, strict=True):
                if self.text.startswith("/proc/") and self.text.endswith("/exe"):
                    pid = int(self.text.split("/")[2])
                    if pid not in fixture.processes:
                        raise FileNotFoundError
                    return PathPart(fixture.processes[pid][1])
                if self.text == "/usr/bin/pipewire-pulse":
                    return PathPart(fixture.installed_target)
                return self
            def samefile(self, other):
                return self.resolve().text == other.resolve().text
            def read_text(self):
                if self.text.startswith("/proc/") and self.text.endswith("/comm"):
                    pid = int(self.text.split("/")[2])
                    if pid not in fixture.processes or pid not in fixture.comms:
                        raise FileNotFoundError
                    return fixture.comms[pid] + "\n"
                raise FileNotFoundError
            def stat(self):
                if self.text.startswith("/proc/"):
                    pid = int(self.text.split("/")[2])
                    if pid not in fixture.processes:
                        raise FileNotFoundError
                    return SimpleNamespace(st_uid=fixture.processes[pid][0], st_mode=0o755)
                if self.text in ("/usr/bin/pipewire-pulse", fixture.installed_target):
                    return SimpleNamespace(st_uid=fixture.installed_uid, st_mode=fixture.installed_mode)
                return SimpleNamespace(st_uid=0, st_mode=0o755)
            def is_file(self):
                return self.text in (fixture.installed_target, "/usr/bin/pipewire-pulse",
                                     "/usr/bin/mock-player", "/usr/bin/wrong-proxy")

        return PathPart(str(name))


class ProxyEvidence(unittest.TestCase):
    def sources(self):
        common = {"client.api": "pipewire-pulse", "pulse.server.type": "unix",
                  "application.process.id": "123"}
        return (dict(common), dict(common), {**common, "pipewire.sec.pid": 4873})

    def verified(self, sources, proc=None):
        proc = proc or FakeProc()
        with patch.object(m, "Path", side_effect=proc.path), patch.object(m.os, "getuid", return_value=1000):
            return m.verified_stream_pid(*sources)

    def test_separate_authenticated_pulse_proxy_and_live_app_pid(self):
        self.assertEqual(self.verified(self.sources()), "123")

    def test_fedora_symlinked_pulse_proxy_binary_and_comm(self):
        app = (1000, "/usr/bin/mock-player")
        proxy = (1000, "/usr/bin/pipewire")
        linked = FakeProc({4873: proxy, 123: app}, installed_target="/usr/bin/pipewire")
        self.assertEqual(self.verified(self.sources(), linked), "123")
        for proc in (
            FakeProc({4873: proxy, 123: app}, installed_target="/usr/bin/pipewire",
                     comms={4873: "pipewire"}),
            FakeProc({4873: proxy, 123: app}, installed_target="/usr/bin/pipewire", comms={}),
            FakeProc({4873: (1000, "/usr/bin/wrong-proxy"), 123: app},
                     installed_target="/usr/bin/pipewire"),
        ):
            self.assertIsNone(self.verified(self.sources(), proc))

    def test_each_pid_hint_is_required_and_agrees(self):
        for pos in range(3):
            for value in (None, "456"):
                with self.subTest(source=pos, value=value):
                    sources = self.sources()
                    if value is None:
                        sources[pos].pop("application.process.id")
                    else:
                        sources[pos]["application.process.id"] = value
                    self.assertIsNone(self.verified(sources))

    def test_remote_or_native_mismatch_rejected(self):
        for pos in range(3):
            for prop, value in (("pulse.server.type", "tcp"), ("client.api", "native")):
                with self.subTest(source=pos, prop=prop):
                    sources = self.sources()
                    sources[pos][prop] = value
                    self.assertIsNone(self.verified(sources))
        self.assertIsNone(self.verified(({"application.process.id": "123"}, {},
                                         {"pipewire.sec.pid": 4873})))

    def test_proxy_and_app_must_be_live_same_user_and_proxy_verified(self):
        valid_proxy = (1000, "/usr/bin/pipewire-pulse")
        valid_app = (1000, "/usr/bin/mock-player")
        cases = [
            FakeProc({123: valid_app}),
            FakeProc({4873: valid_proxy}),
            FakeProc({4873: (1001, valid_proxy[1]), 123: valid_app}),
            FakeProc({4873: valid_proxy, 123: (1001, valid_app[1])}),
            FakeProc({4873: (1000, "/usr/bin/wrong-proxy"), 123: valid_app}),
            FakeProc(installed_uid=1000),
            FakeProc(installed_mode=0o775),
        ]
        for n, proc in enumerate(cases):
            with self.subTest(case=n):
                self.assertIsNone(self.verified(self.sources(), proc))

