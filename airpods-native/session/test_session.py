import sys,unittest
from unittest.mock import Mock,patch
import session as m
class Tests(unittest.TestCase):
 def setUp(self):
    timer = patch.object(m.GLib, 'timeout_add')
    self.timer = timer.start()
    self.addCleanup(timer.stop)
    self.s=m.Session.__new__(m.Session)
    self.s.routing=m.Routing('01:02:03:04:05:06')
    self.s.other_output_chosen=lambda: False
    self.s.release_time=None
    self.s.codec_checked=True
    self.s.voice=self.s.phone_busy=False
    self.s.interrupted=self.s.ring=None
    self.s.case=m.CaseOpen()
    self.s.clear_since=None
    self.s.idle=m.Idle()
    self.s.previous=2
    self.s.paused=None
    self.s.alerts=set()
    self.s.last_popup=0
    self.s.bus=Mock()
    self.s.bus.call.return_value=(123,)
    self.s.route=Mock(return_value={'index':7,'state':'RUNNING','name':'speaker'})
    self.target=m.media.Target('org.mpris.MediaPlayer2.example',':1.9','Playing',True,True)
    self.s.players=Mock(return_value=[self.target])
    self.s.bus.owner.return_value=self.target.owner
    self.s.bus.prop.return_value={'mpris:trackid':'/track/2','xesam:title':'Test track'}
    self.s.last_advert=(10,(True,5))
    self.s.playing=False
    self.s.intent_previous=None
    self.s.mpris_seen={}
    self.s.mpris_play_edges={}
    self.s.pending_player=None
    self.s.pair=Mock(return_value=(False,False))
    self.s.device='test'
    self.s.tag='FIXTURE'
    self.s.scan=Mock()
    self.s.call=Mock()
    output=patch.object(m,'audio',return_value='speaker')
    output.start()
    self.addCleanup(output.stop)
    self.stream={'index':42,'sink':9,'corked':False,'mute':False,
                 'properties':{'application.process.id':'123','object.serial':'55','client.id':'7','media.role':'music'}}
    self.rows={'sinks':[{'index':7,'name':'speaker','state':'RUNNING'},
                        {'index':9,'name':'bluez_output.FIXTURE.1','state':'RUNNING'}],'sink-inputs':[self.stream]}
    self.graph=[{'id':7,'type':'PipeWire:Interface:Client','info':{'props':{'pipewire.sec.pid':123}}},
                {'id':42,'type':'PipeWire:Interface:Node','info':{'state':'running','props':dict(self.stream['properties'])}}]
    self.audio=patch.object(m,'nodes',side_effect=lambda k: self.rows.get(k,[]))
    self.audio.start()
    self.addCleanup(self.audio.stop)
    graph=patch.object(m.subprocess,'check_output',side_effect=lambda argv,**kw:
        m.json.dumps(self.graph).encode() if argv==['pw-dump'] else (_ for _ in ()).throw(AssertionError('real command forbidden')))
    graph.start()
    self.addCleanup(graph.stop)
    targets=patch.object(m.media,'list_targets',side_effect=lambda *_:self.s.players())
    targets.start()
    self.addCleanup(targets.stop)
 def test_idle(self):
    p=m.Idle()
    for x in range(120):self.assertFalse(p.tick(x,True))
    self.assertTrue(p.tick(120,True))
    self.assertFalse(p.tick(121,True))
 def test_interrupt(self):
    p=m.Idle()
    for x in range(140):self.assertFalse(p.tick(x,x!=90))
    self.assertFalse(p.tick(400,True))
 @patch.object(m.media,'apply')
 def test_removal(self,apply):
    self.s.pair.return_value=True,True
    self.s.wear(1);self.s.wear(0)
    self.s.players.return_value=[]
    self.s.wear(2);self.s.wear(2)
    self.assertEqual([a.args[1] for a in apply.call_args_list],['pause','play'])
 @patch.object(m.media,'apply')
 def test_changed_track(self,apply):
    self.s.pair.return_value=True,True
    self.s.wear(1);self.s.players.return_value=[]
    self.s.bus.prop.return_value={'mpris:trackid':'/track/3','xesam:title':'Other track'}
    self.s.wear(2)
    self.assertEqual(apply.call_count,1)
 @patch.object(m.media,'apply')
 def test_manual_pause(self,apply):
    self.s.players.return_value=[]
    self.s.wear(1);self.s.wear(2)
    apply.assert_not_called()
 @patch.object(m.media,'apply')
 def test_wrong_route(self,apply):
    self.stream['sink']=7  # real stream is on DP, not selected AirPods
    self.s.wear(1);apply.assert_not_called()
 @patch.object(m,'notify')
 def test_charging(self,notify):
    for percent in [21,20,19,18,32,20]:
        self.s.battery([dict(component='case',percent=percent,indicator='no-indicator')])
    self.assertEqual(notify.call_count,2)
 @patch.object(m.media,'apply')
 def test_phone(self,apply):
    for state in [6,7,9,15]:
        self.s.playing=False
        self.s.last_advert=(10,(True,state))
        self.s.takeover(11)
    self.s.call.assert_not_called()
    apply.assert_not_called()
 @patch.object(m.media,'apply')
 @patch.object(m.time,'monotonic',return_value=11)
 def test_take(self,clock,apply):
    self.stream['sink']=7
    s=self.s
    s.transfer_stream=Mock()
    self.rows['sink-inputs']=[]
    s.takeover(10)
    self.rows['sink-inputs']=[self.stream]
    s.takeover(10.2)
    s.transfer_stream.assert_not_called()
    s.takeover(11)
    s.transfer_stream.assert_called_once()
    self.assertEqual(s.transfer_stream.call_args.kwargs['expected_key'][-2:],(self.target.owner,'/track/2'))
    s.call.assert_not_called()
    apply.assert_not_called()
 def test_transient_play_does_not_reclaim(self):
    self.stream['sink']=7
    s=self.s
    s.transfer_stream=Mock()
    self.rows['sink-inputs']=[]
    s.takeover(10)
    self.rows['sink-inputs']=[self.stream]
    s.takeover(10.2)
    self.rows['sink-inputs']=[]
    s.players.return_value=[]
    s.takeover(10.8)
    s.transfer_stream.assert_not_called()
    s.call.assert_not_called()

 def test_phone_pause_resume_does_not_reclaim(self):
    self.s.players.return_value=[]
    for t,state in enumerate([5,4,5,4,4,5],10):
        self.s.observe_activity(t,(True,state))
        self.s.takeover(t)
    self.s.call.assert_not_called()

 def test_call_cancels_pending_play(self):
    self.stream['sink']=7
    self.rows['sink-inputs']=[]
    self.s.takeover(10)
    self.rows['sink-inputs']=[self.stream]
    self.s.takeover(10.2)
    self.s.observe_activity(10.3,(True,6))
    self.s.takeover(10.8)
    self.assertIsNone(self.s.pending_player)
    self.s.call.assert_not_called()

 def test_unworn(self):
    self.s.last_advert=(10,(False,5));self.s.takeover(11)
    self.s.call.assert_not_called()
 def test_stale(self):
    self.s.takeover(20)
    self.s.call.assert_not_called()
 def test_route_change(self):
    self.s.tag='PAIRED'
    self.s.pair.return_value=(True,True)
    with patch.object(m,'nodes',side_effect=[[{'name':'bluez_output.PAIRED'}],[]]),patch.object(m,'audio',side_effect=['speaker','','bluez_output.PAIRED']) as audio:
        self.assertIsNotNone(m.Session.route(self.s,'speaker'))
        audio.assert_any_call('set-default-sink','bluez_output.PAIRED')
 def test_paused_ytm_can_route(self):
    s=self.s
    s.tag='PAIRED'
    s.pair.return_value=True,True
    target=m.media.Target('org.mpris.MediaPlayer2.ytm_rs',':1.9','Playing',True,True)
    s.bus.owner.return_value=target.owner
    s.paused_music=Mock(return_value=True)
    with patch.object(m,'nodes',side_effect=[[{'name':'bluez_output.PAIRED'}],[{'corked':False}]]), patch.object(m,'audio',side_effect=['speaker','','bluez_output.PAIRED']):
        self.assertIsNotNone(m.Session.route(s,'speaker',target))
    s.paused_music.assert_called_once()

 @patch.object(m.media,'apply')
 def test_live_routing(self,apply):
    s=self.s
    s.tag='PAIRED'
    s.system=Mock()
    target=self.target
    key=('stream','55','123','music',target.owner,'/track/2')
    s.intent_previous=key
    candidate=(key,self.stream,target,'123',True)
    s.intent_candidate=Mock(return_value=candidate)
    s.pair=Mock(side_effect=lambda:(True,True) if s.system.call.called else (False,False))
    rows={'sinks':[{'name':'bluez_output.PAIRED'}],'sink-inputs':[self.stream]}
    with patch.object(m,'nodes',side_effect=lambda kind: rows.get(kind,[])), patch.object(m,'audio',return_value='speaker') as audio, patch.object(m.time,'monotonic',return_value=10.5):
        self.assertTrue(s.transfer_stream(self.stream,'speaker',True,target,'123',expected_key=key))
        audio.assert_any_call('move-sink-input','42','bluez_output.PAIRED')
        audio.assert_called_with('unload-module','speaker')
        self.assertFalse(any(c.args[0]=='set-default-sink' for c in audio.call_args_list))
        apply.assert_not_called()

 def test_non_mpris_music(self):
    self.stream['sink']=7
    s=self.s
    s.players.return_value=[]
    s.transfer_stream=Mock()
    self.rows['sink-inputs']=[]
    s.takeover(10)
    self.rows['sink-inputs']=[self.stream]
    s.takeover(10.1)
    s.transfer_stream.assert_not_called()
    with patch.object(m.time,'monotonic',return_value=10.5):
        s.takeover(10.5)
    s.transfer_stream.assert_called_once()
    self.assertIs(s.transfer_stream.call_args.args[0],self.stream)
    self.assertIsNone(s.transfer_stream.call_args.args[3])

 def test_paused_music_stream_does_not_reclaim(self):
    self.stream['sink']=7
    s=self.s
    s.players.return_value=[]
    s.transfer_stream=Mock()
    paused=m.media.Target('org.mpris.MediaPlayer2.cider',':1.9','Paused',True,True)
    with patch.object(m.media,'list_targets',return_value=[paused]):
        s.takeover(10)
        s.takeover(10.31)
        self.assertIsNone(s.intent_previous)
        s.transfer_stream.assert_not_called()

 def test_no_notification_takeover(self):
    s=self.s
    s.players.return_value=[]
    s.transfer_stream=Mock()
    row={'index':9,'properties':{'object.serial':'100','media.role':'event'}}
    with patch.object(m,'nodes',side_effect=lambda k: [row] if k=='sink-inputs' else []):
        s.takeover(10)
        s.takeover(10.31)
        s.transfer_stream.assert_not_called()

 def test_browser_and_game(self):
    self.stream['sink']=7
    # Two active streams are ambiguous; do not change the shared default route.
    s=self.s
    s.transfer_stream=Mock()
    game={'index':44,'sink':7,'corked':False,'mute':False,
          'properties':{'media.role':'game','application.process.id':'456','object.serial':'56','client.id':'8'}}
    self.graph.extend([{'id':8,'type':'PipeWire:Interface:Client','info':{'props':{'pipewire.sec.pid':456}}},
                       {'id':44,'type':'PipeWire:Interface:Node','info':{'state':'running','props':dict(game['properties'])}}])
    self.rows['sink-inputs']=[]
    s.takeover(10)
    self.rows['sink-inputs']=[self.stream,game]
    s.takeover(10.2)
    s.takeover(10.8)
    s.transfer_stream.assert_not_called()

 def test_dual_host_play_once(self):
    s=self.s
    s.pair.return_value=True,True
    s.routing=Mock()
    s.routing.last_playing=False
    s.routing.ready.return_value=True
    key=('stream','55','123','music',self.target.owner,'/track/2')
    sample=(key,self.stream,self.target,'123',True)
    s.intent_candidate=Mock(side_effect=[False,sample,sample,sample])
    with patch.object(m.time,'monotonic') as clock:
        for now in (10.0,10.2,10.5,10.8):
            clock.return_value=now
            s.local_play_edge()
    s.routing.command.assert_called_once_with(s.bus,True)
    s.call.assert_not_called()

 def test_dual_host_pause_does_not_yield(self):
    s=self.s
    s.routing=Mock()
    s.routing.last_playing=True
    s.players.return_value=[]
    s.local_play_edge()
    s.routing.command.assert_not_called()
    s.call.assert_not_called()

 def test_dual_host_call_blocks_yield(self):
    s=self.s
    s.routing=Mock()
    s.voice=True
    s.pair.return_value=True,True
    s.yield_media('route request')
    s.routing.command.assert_not_called()
    s.call.assert_not_called()

 def test_fast_play_signal(self):
    self.s.pending_player=None
    self.s.intent_previous=False
    self.s.tick=Mock()
    event=Mock()
    event.unpack.return_value=(m.media.IFACE,{'PlaybackStatus':'Playing'},[])
    with patch.object(m.GLib,'idle_add') as idle:
        self.s.player_changed(None,None,None,None,None,event)
        idle.assert_called_once_with(self.s.check_play)
    self.assertFalse(self.s.check_play())
    self.s.tick.assert_called_once()

 def test_preserve_explicit_route(self):
    self.s.tag='PAIRED'
    with patch.object(m,'nodes',return_value=[{'name':'bluez_output.PAIRED'}]),patch.object(m,'audio',return_value='manual') as audio:
        self.assertIsNone(m.Session.route(self.s,'speaker'))
        self.assertEqual(audio.call_count,1)
 def test_ytm_idle(self):
    self.s.bus.names.return_value=['org.mpris.MediaPlayer2.ytm_rs']
    self.s.bus.owner.return_value=':1.9'
    stream={'sink':9,'properties':{'client.id':'73','object.serial':'338'}}
    graph=[{'id':73,'type':'PipeWire:Interface:Client','info':{'props':{'pipewire.sec.pid':123}}},
           {'id':74,'type':'PipeWire:Interface:Node','info':{'props':{'client.id':73,'object.serial':338}}}]
    with patch.object(m,'nodes',side_effect=lambda kind: [stream] if kind=='sink-inputs' else ([{'index':9,'name':'bluez_output.FIXTURE.1','state':'RUNNING'}] if kind=='sinks' else [])),patch.object(m.media,'inspect') as inspect,patch.object(m.subprocess,'check_output',return_value=m.json.dumps(graph)):
        inspect.return_value=m.media.Target('org.mpris.MediaPlayer2.ytm_rs',':1.9','Paused',True,True)
        self.assertTrue(self.s.quiet())
        self.assertFalse(self.s.paused_music([stream,stream]))
        self.assertFalse(m.stream_owned_by(stream,124))
        inspect.return_value=self.target
        self.assertFalse(self.s.quiet())
 def test_release_guard(self):
    self.s.release_time=10.5
    self.s.takeover(11)
    self.s.call.assert_not_called()
    self.assertIsNone(self.s.playing)
 def test_voice(self):
    t={'Device':'test','State':'active','UUID':'0000111e-0000-1000-8000-00805f9b34fb'}
    rows={'path':{'org.bluez.MediaTransport1':t}}
    self.assertTrue(m.voice_transport(rows,'test'))
    self.assertFalse(m.voice_transport(rows,'elsewhere'))
    t['UUID']='0000110b-0000-1000-8000-00805f9b34fb'
    self.assertFalse(m.voice_transport(rows,'test'))
 def test_call_latch(self):
    for state in (7,6,9,15,4):
        self.s.observe_activity(10,(True,state))
        self.assertTrue(self.s.blocked())
        self.assertFalse(self.s.quiet())
        self.s.takeover(11)
    self.s.call.assert_not_called()
    self.s.observe_activity(30,(True,4))
    self.assertTrue(self.s.blocked())
    self.s.observe_activity(33,(True,4))
    self.assertFalse(self.s.blocked())
 def test_mic_and_role(self):
    for kind,row in [('sources',dict(state='RUNNING',name='mic')),
                     ('sink-inputs',{'properties':{'media.role':'Phone'}}),
                     ('source-outputs',{'properties':{'media.role':'Communication'}})]:
        with patch.object(m,'nodes',side_effect=lambda k:[row] if k==kind else []):
            self.assertFalse(self.s.quiet())
            self.s.playing=False
            self.s.takeover(11)
            self.s.call.assert_not_called()
 def test_pause(self):
    s=self.s
    s.proximity=Mock()
    s.proximity.poll.return_value=None
    s.last_tick=None
    s.pair.return_value=True,True
    s.status=Mock(return_value={'managed_provider':{'state':'managed'}})
    s.process=Mock()
    s.players.return_value=[]
    rows=[{'sink':7,'properties':{'media.role':'Video'}}]
    s.bus.names.return_value=[]
    with patch.object(m,'nodes',side_effect=lambda k: rows if k=='sink-inputs' else []),patch.object(m.time,'monotonic') as clock:
        clock.return_value=10
        s.tick()
        rows.clear()
        s.route.return_value['state']='IDLE'
        s.paused=(None,None,2,100)
        for t in (11,14):
            clock.return_value=t
            s.tick()
            s.call.assert_not_called()
        s.paused=None
        for t in (15,16):
            clock.return_value=t
            s.tick()
            s.call.assert_not_called()
        for t in range(17,320):
            clock.return_value=t
            if t==20: s.route.return_value['state']='SUSPENDED'
            if t==310:
                rows.append({'sink':7,'properties':{'media.role':'Video'}})
                s.route.return_value['state']='RUNNING'
            self.assertTrue(s.tick())
            s.call.assert_not_called()
        self.assertEqual(s.process.call_count,308)
 def test_aac_profile(self):
    s=self.s
    s.tag='TEST'
    s.pair.return_value=(True,True)
    card=dict(name='bluez_card.TEST',active_profile='a2dp-sink-sbc',profiles={'a2dp-sink-aac':{'available':True}})
    sink=dict(name='bluez_output.TEST.1',properties={'api.bluez5.codec':'sbc'})
    with patch.object(m,'nodes',side_effect=lambda k: {'sinks':[sink],'cards':[card]}.get(k,[])), patch.object(m,'audio') as ctl:
        s.voice=True
        self.assertFalse(s.prefer_aac())
        s.voice=False
        card['name']='bluez_card.OTHER'
        self.assertFalse(s.prefer_aac())
        card['name']='bluez_card.TEST'
        self.assertTrue(s.prefer_aac())
        sink['properties']['api.bluez5.codec']='aac'
        self.assertTrue(s.prefer_aac())
        ctl.assert_called_once_with('set-card-profile','bluez_card.TEST','a2dp-sink-aac')
 @patch.object(m.media,'apply')
 @patch.object(m.time,'monotonic',return_value=11)
 def test_ring_and_resume(self,clock,apply):
    s=self.s
    s.pair.return_value=True,True
    s.players.side_effect=[[self.target],[],[],[],[]]
    s.bus.owner.return_value=self.target.owner
    s.bus.prop.side_effect=lambda o,k:'Paused' if k=='PlaybackStatus' else {'mpris:trackid':'/track/2','xesam:title':'Test track'}
    s.observe_activity(10,(True,7))
    s.incoming(11)
    s.call.assert_called_once_with('test',m.DEVICE,'Disconnect',12000)
    self.assertIsNotNone(s.interrupted)
    s.players.side_effect=None
    s.players.return_value=[]
    s.pair.return_value=False,False
    s.observe_activity(13,(True,6))
    s.return_after_call(14,False,False)
    self.assertEqual(s.call.call_count,1)
    s.observe_activity(20,(True,9))
    s.observe_activity(21,(True,4))
    s.observe_activity(24,(True,4))
    clock.return_value=24
    self.stream['sink']=7  # only the previously interrupted paused stream
    self.stream['corked']=True
    self.graph[1]['info']['state']='idle'
    prior_airpods=self.rows['sinks'].pop()
    def connect(_device,_iface,method,_timeout):
        if method=='Connect':
            s.pair.return_value=True,True
            self.rows['sinks'].append(prior_airpods)
    s.call.side_effect=connect
    def audio(*args):
        if args[0]=='move-sink-input':
            self.assertEqual(args[1:],('42','bluez_output.FIXTURE.1'))
            self.stream['sink']=9
            return ''
        return 'speaker'
    paused=m.media.Target(self.target.name,self.target.owner,'Paused',True,True)
    with patch.object(m.media,'list_targets',return_value=[paused]), patch.object(m,'audio',side_effect=audio) as ctl:
        s.return_after_call(24,False,False)
        self.assertFalse(any(c.args[0]=='set-default-sink' for c in ctl.call_args_list))
    self.assertEqual([c.args[2] for c in s.call.call_args_list],['Disconnect','Connect'])
    self.assertEqual([c.args[1] for c in apply.call_args_list],['pause','play'])
    self.assertIsNone(s.interrupted)
 @patch.object(m.media,'apply')
 @patch.object(m.time,'monotonic')
 def test_ring_resume_if_already_connected(self,clock,apply):
    s=self.s
    for sink,expected in ((9,['pause','play']),(7,['pause'])):
        with self.subTest(actual_sink=sink):
            # Start with a genuinely interrupted, verified playback on AirPods.
            s.phone_busy=False
            s.ring=s.interrupted=None
            s.pair.return_value=True,True
            s.players.return_value=[self.target]
            self.stream['sink']=9
            self.stream['corked']=False
            self.graph[1]['info']['state']='running'
            s.bus.prop.side_effect=lambda o,k:'Paused' if k=='PlaybackStatus' else {'mpris:trackid':'/track/2','xesam:title':'Test track'}
            apply.reset_mock()
            s.call.reset_mock()
            apply.side_effect=lambda *_: setattr(s.players,'return_value',[])
            clock.return_value=11
            s.observe_activity(10,(True,7))
            s.incoming(11)
            self.assertIsNotNone(s.interrupted)
            s.call.assert_called_once_with('test',m.DEVICE,'Disconnect',12000)
            # Pair already reconnected externally, but a paused stream on DP
            # must never be resumed as if it were still routed to AirPods.
            self.stream['sink']=sink
            self.stream['corked']=True
            self.graph[1]['info']['state']='idle'
            s.observe_activity(12,(True,4))
            s.observe_activity(15,(True,4))
            clock.return_value=15
            paused=m.media.Target(self.target.name,self.target.owner,'Paused',True,True)
            with patch.object(m.media,'list_targets',return_value=[paused]):
                s.return_after_call(15,True,True)
            self.assertEqual([c.args[1] for c in apply.call_args_list],expected)
            self.assertEqual([c.args[2] for c in s.call.call_args_list],['Disconnect'])
            self.assertIsNone(s.interrupted)
 @patch.object(m.media,'apply')
 def test_ring_guard(self,apply):
    for state,voice in [(6,False),(9,False),(7,True)]:
        self.s.phone_busy=False
        self.s.voice=voice
        self.s.observe_activity(10,(True,state))
        self.s.incoming(11)
    apply.assert_not_called()
    self.s.call.assert_not_called()
 def test_no_resume_on_intervention(self):
    s=self.s
    for state in (0,5,15):
        s.interrupted=self.target,(),200,'speaker',('old',)
        s.observe_activity(10,(True,state))
        self.assertIsNone(s.interrupted)
    s.interrupted=self.target,(),200,'speaker',('old',)
    s.return_after_call(15,False,False)
    self.assertIsNone(s.interrupted)
    s.call.assert_not_called()
 def test_empty_case_cancels_pending_connection(self):
    case = self.s.case
    case.observe(10, bytes([0]*5+[0x44,0,0,1]), 0)
    case.observe(14, bytes(9), 0)
    self.assertFalse(case.ready(16, (16, (False, 0))))

 def test_worn_during_case_grace_period(self):
    case = self.s.case
    case.observe(10, bytes([0]*5+[0x44,0,0,1]), 0)
    self.assertFalse(case.ready(16, (16, (True, 0))))
    self.assertFalse(case.ready(17, (17, (False, 0))))

 def test_resume_cancels_case_actions(self):
    s = self.s
    s.proximity = Mock()
    s.proximity.poll.return_value = None
    s.last_tick = 10
    s.case.pending = 8
    s.case.idle_since = 9
    s.pair.return_value = True, True
    s.status = Mock(return_value={'managed_provider': {'state': 'managed'}})
    s.process = Mock()
    s.prefer_aac = Mock(return_value=True)
    with patch.object(m.time, 'clock_gettime', return_value=45):
        self.assertTrue(s.tick())
    self.assertIsNone(s.case.pending)
    self.assertIsNone(s.case.idle_since)
    s.prefer_aac.assert_called_once()
    s.call.assert_not_called()

 def test_case_edge(self):
    s=self.s
    data=bytearray(27)
    data[5]=0x44
    self.assertTrue(s.case.observe(10,data,0))
    self.assertFalse(s.case.ready(11,(10,(False,0))))
    self.assertFalse(s.case.observe(11,data,0))
    s.last_advert=11,(False,0)
    self.assertFalse(s.from_case(11))
    s.last_advert=16,(False,0)
    self.assertTrue(s.from_case(16))
    s.call.assert_called_once_with('test',m.DEVICE,'Connect',10000)
    self.assertFalse(s.case.observe(25,data,0))
    self.assertFalse(s.from_case(25))
    data[8]=9
    self.assertFalse(s.case.observe(26,data,0))
    data[8]=2
    self.assertTrue(s.case.observe(27,data,0))
 def test_case_does_not_steal(self):
    s=self.s
    for state in [4,5,6,7,9,15]:
        s.case=m.CaseOpen()
        s.case.observe(10,bytes([0]*5+[4,0,0,1]),0)
        s.last_advert=16,(False,state)
        self.assertFalse(s.from_case(16))
    for condition in ['phone_busy','voice','interrupted']:
        s.case=m.CaseOpen()
        s.case.observe(10,bytes([0]*5+[4,0,0,1]),0)
        s.last_advert=16,(False,0)
        setattr(s,condition,True)
        self.assertFalse(s.from_case(16))
        setattr(s,condition,False)
    s.call.assert_not_called()
 @patch.object(m.time,'monotonic',return_value=11)
 def test_manual_output(self,clock):
    s=self.s
    s.tag='TEST'
    s.phone_busy=True
    self.assertEqual(s.choose_pods(),'busy')
    s.phone_busy=False
    s.last_advert=None
    s.call.assert_not_called()
    s.pair.side_effect=[(False,False),(True,True)]
    with patch.object(m,'nodes',side_effect=lambda k:[{'name':'bluez_output.TEST.1'}] if k=='sinks' else []),patch.object(m,'audio',return_value='bluez_output.TEST.1') as ctl:
        self.assertEqual(s.choose_pods(),'ok')
        ctl.assert_any_call('set-default-sink','bluez_output.TEST.1')
    s.call.assert_called_once_with('test',m.DEVICE,'Connect',12000)
 def test_connected_manual_output(self):
    s=self.s
    s.tag='TEST'
    s.pair.return_value=True,True
    with patch.object(m,'nodes',side_effect=lambda k:[{'name':'bluez_output.TEST.1'},{'name':'bluez_output.OTHER.1'}] if k=='sinks' else []),patch.object(m,'audio',side_effect=['','monitor','bluez_output.TEST.1']),patch.object(m.time,'sleep',return_value=None):
        self.assertEqual(s.choose_pods(),'ok')
        s.call.assert_not_called()
 def test_manual_call_lock(self):
    for state in [6,7,9,15]:
        self.s.last_advert=(0,(True,state))
        self.assertEqual(self.s.choose_pods(),'busy')
    self.s.call.assert_not_called()
class AloneFlag(unittest.TestCase):
    def test_published_only_on_fresh_solo_report_and_cleared(self):
        import session as m
        s=m.Session.__new__(m.Session)
        s.routing=Mock(alone=False, host_time=100)
        with patch.object(m.subprocess,'run') as run:
            s.publish_alone(101,True); run.assert_not_called()
            s.routing.alone=True
            s.publish_alone(101,True)
            self.assertEqual(run.call_args.args[0],['pw-metadata','0','airpods-native.alone','true'])
            s.publish_alone(125,True)  # report older than 20 s
            self.assertEqual(run.call_args.args[0],['pw-metadata','-d','0','airpods-native.alone'])
            self.assertEqual(run.call_count,2)


class HoldFlag(unittest.TestCase):
    def test_only_while_peer_plays_and_user_is_away(self):
        import session as m
        s=m.Session.__new__(m.Session)
        now=m.time.monotonic()
        s.routing=Mock(peer=b'iphone', source=(b'iphone',2), host_time=now, source_time=now)
        s.bus=Mock(call=Mock(return_value=(20000,)))
        s.phone_busy=False
        with patch.object(m,'local_call',return_value=False), patch.object(m.subprocess,'run') as run:
            s.publish_hold()
            self.assertEqual(run.call_args.args[0],['pw-metadata','0','airpods-native.hold','true'])
            s.bus.call.return_value=(100,); s.publish_hold()
            self.assertEqual(run.call_args.args[0],['pw-metadata','-d','0','airpods-native.hold'])
            s.bus.call.return_value=(20000,)
            for source in ((b'iphone',0),(b'fedora',2),None):
                s.routing.source=source; s.publish_hold()
            self.assertEqual(run.call_count,2)
            s.bus.call.return_value=(100,)  # user is at the computer
            s.routing.source=(b'iphone',1); s.publish_hold()
            self.assertEqual(run.call_args.args[0],['pw-metadata','0','airpods-native.hold','true'])
            s.routing.source=(b'iphone',0); s.publish_hold()
            self.assertEqual(run.call_args.args[0],['pw-metadata','-d','0','airpods-native.hold'])
            count=run.call_count  # a link silent for longer than 45 s is not believed
            s.routing.source=(b'iphone',1); s.routing.host_time=s.routing.source_time=now-60
            s.publish_hold(); self.assertEqual(run.call_count,count)


class KeepConnected(unittest.TestCase):
    def test_backs_off_after_a_drop_while_worn(self):
        s=m.Session.__new__(m.Session)
        s.blocked=Mock(return_value=False); s.scan=Mock(); s.call=Mock(); s.device='dev'
        s.keep_connected(1, True)
        for now,expected in ((100,False),(107,False),(108,True),(120,False),(130,True),(160,True)):
            self.assertEqual(s.keep_connected(now, False), expected, now)
        s.keep_connected(161, True); s.last_wear=0
        self.assertFalse(s.keep_connected(300, False))
        self.assertEqual(s.call.call_count,3)

    def test_links_after_a_reboot_and_never_gives_up(self):
        s=m.Session.__new__(m.Session)
        s.blocked=Mock(return_value=False); s.scan=Mock(); s.call=Mock(); s.device='dev'
        tried=[now for now in range(0,1300) if s.keep_connected(now, False)]
        self.assertEqual(tried,[8,30,60,120,300,600,900,1200])
        s.blocked.return_value=True
        self.assertFalse(s.keep_connected(1600, False))  # not during a call


class CallLockExpiry(unittest.TestCase):
    def test_stale_lock_is_released_but_a_reported_call_keeps_it(self):
        s=m.Session.__new__(m.Session)
        s.routing=Mock(peer=b'iphone', source=(b'iphone',1), host_time=200, source_time=200)
        s.phone_busy=True; s.clear_since=None; s.last_advert=(100,(True,6))
        s.expire_call_lock(105); self.assertTrue(s.phone_busy)
        s.expire_call_lock(200); self.assertTrue(s.phone_busy)
        s.routing.source=(b'iphone',2); s.expire_call_lock(200); self.assertFalse(s.phone_busy)
        s.phone_busy=True; s.routing.source=(b'iphone',1)
        s.expire_call_lock(246); self.assertFalse(s.phone_busy)  # the link went silent


class SoundCacheTest(unittest.TestCase):
    def test_answers_are_kept_only_while_changes_are_reported(self):
        with patch.object(m.threading,'Thread'):
            cache=m.SoundCache()
        ask=Mock(side_effect=['a','b','c','d'])
        self.assertEqual([cache.get('k',ask),cache.get('k',ask)],['a','b'])
        cache.live=True
        self.assertEqual([cache.get('k',ask),cache.get('k',ask)],['c','c'])
        cache.clear()
        self.assertEqual(cache.get('k',ask),'d')


class BrowserWear(unittest.TestCase):
    def test_removal_pauses_a_browser_and_return_resumes_it(self):
        s=m.Session.__new__(m.Session)
        target=Mock(owner=':1.5'); target.name='org.mpris.MediaPlayer2.firefox'
        s.current_media=Mock(return_value=None); s.browser_media=Mock(return_value=(target,'track'))
        s.airpods_sink=Mock(return_value={'index':9}); s.pair=Mock(return_value=(True,True))
        s.blocked=Mock(return_value=False); s.players=Mock(return_value=[])
        s.bus=Mock(owner=Mock(return_value=':1.5'))
        s.previous, s.paused = 1, None
        with patch.object(m,'player_track',return_value='track'), patch.object(m.media,'apply') as apply:
            s.wear(0); s.wear(1)
        self.assertEqual([c.args[1] for c in apply.call_args_list],['pause','play'])


class LocalCall(unittest.TestCase):
    def test_reclaims_only_from_playback_during_a_fedora_call(self):
        s=m.Session.__new__(m.Session)
        s.routing=Mock(peer=b'iphone', source=(b'iphone',2)); s.pair=Mock(return_value=(True,True))
        s.airpods_sink=Mock(return_value={'name':'bluez_output.x','state':'SUSPENDED','index':9}); s.bus=Mock()
        rows=[{'sink':9,'corked':False}]
        with patch.object(m,'nodes',side_effect=lambda kind: rows), patch.object(m,'local_call',return_value=True) as call, patch.object(m.subprocess,'run') as run, \
             patch.object(m.GLib,'timeout_add') as later, patch.object(m.subprocess,'Popen') as wake:
            s.keep_local_call(100); s.keep_local_call(101)
            self.assertEqual(s.routing.command.call_count,1); run.assert_not_called()
            later.assert_called_once_with(1200, s.restart_output)
            s.restart_output(); later.assert_called_with(300, s.restart_output, '0')
            s.restart_output('0')
            self.assertEqual([c.args[0][-1] for c in run.call_args_list],['1','0'])
            wake.assert_called_once()
            s.routing.source=(b'iphone',1); s.keep_local_call(110)   # phone call wins
            s.routing.source=(b'iphone',2); call.return_value=False; s.keep_local_call(120)
        self.assertEqual(s.routing.command.call_count,1)
        with patch.object(m,'nodes',return_value=[{'sink':3,'corked':False}]), patch.object(m,'local_call',return_value=True):
            s.routing.source=(b'iphone',2); s.keep_local_call(130)  # call is on the speakers
        self.assertEqual(s.routing.command.call_count,1)

    def test_only_an_explicit_other_output_blocks_takeover(self):
        s=m.Session.__new__(m.Session); s.tag='AA_BB'
        for text,expected in (("value:'{\"name\":\"alsa_output.hdmi\"}'",True),
                              ("value:'{\"name\":\"bluez_output.AA_BB.1\"}'",False),('',False)):
            with patch.object(m.subprocess,'check_output',return_value=text):
                self.assertEqual(s.other_output_chosen(),expected,text)


class ManualPin(unittest.TestCase):
    def test_pins_only_on_a_switch_to_airpods_and_beats_playback_not_calls(self):
        s=m.Session.__new__(m.Session)
        s.other_output_chosen=Mock(return_value=False); s.pair=Mock(return_value=(True,True))
        s.watch_choice(1); self.assertFalse(s.pinned)  # already selected at start
        s.other_output_chosen.return_value=True; s.watch_choice(3)
        s.other_output_chosen.return_value=False; s.watch_choice(5); self.assertTrue(s.pinned)
        s.routing=Mock(peer=b'iphone', source=(b'iphone',2)); s.bus=Mock()
        with patch.object(m.GLib,'timeout_add'), patch.object(m,'local_call',return_value=False):
            s.keep_local_call(10)
            s.routing.source=(b'iphone',1); s.keep_local_call(20)
        self.assertEqual(s.routing.command.call_count,1)
        s.other_output_chosen.return_value=True; s.watch_choice(30); self.assertFalse(s.pinned)


class CallResume(unittest.TestCase):
    def session(self, status='Playing'):
        s=m.Session.__new__(m.Session)
        self.target=Mock(owner=':1.5'); self.target.name='org.mpris.MediaPlayer2.firefox'
        self.status=[status]
        s.bus=Mock(owner=Mock(return_value=':1.5'), prop=Mock(side_effect=lambda *a: self.status[0]))
        s.routing=Mock(peer=b'iphone', local=b'fedora', source=(b'iphone',1))
        s.voice=False; s.pair=Mock(return_value=(True,True)); s.publish_hold=Mock()
        s.seen=(99, self.target, 'track')
        return s

    def apply(self, bus, action, *a):
        self.status[0]='Paused' if action=='pause' else 'Playing'

    def test_pause_on_call_and_resume_three_seconds_after(self):
        s=self.session()
        with patch.object(m,'player_track',return_value='track'), patch.object(m,'local_call',return_value=False), \
             patch.object(m.media,'apply',side_effect=self.apply) as apply:
            s.call_watch(100); self.assertEqual(self.status,['Paused'])
            s.routing.source=(b'iphone',0); s.call_watch(110)
            s.routing.source=(b'iphone',1); s.call_watch(111)  # ringing flicker
            s.routing.source=(b'iphone',2); s.call_watch(140); s.call_watch(142)
            self.assertEqual(self.status,['Paused'])
            s.call_watch(143); s.call_watch(144)
        self.assertEqual([c.args[1] for c in apply.call_args_list],['pause','play'])

    def test_stale_or_changed_player_is_left_alone(self):
        for case in ('stale','user_played','other_track'):
            s=self.session(); track=['track']
            with patch.object(m,'player_track',side_effect=lambda *a: track[0]), \
                 patch.object(m,'local_call',return_value=False), \
                 patch.object(m.media,'apply',side_effect=self.apply) as apply:
                s.call_watch(110 if case=='stale' else 100)
                if case=='user_played': self.status[0]='Playing'
                if case=='other_track': track[0]='next'
                s.routing.source=(b'iphone',0); s.call_watch(150); s.call_watch(160)
            self.assertNotIn('play',[c.args[1] for c in apply.call_args_list], case)


class BorrowedByNotification(unittest.TestCase):
    def session(self):
        s=m.Session.__new__(m.Session)
        s.routing=Mock(peer=b'iphone', local=b'fedora', source=(b'fedora',2))
        s.pair=Mock(return_value=(True,True)); s.blocked=Mock(return_value=False); s.ring=None
        s.other_output_chosen=Mock(return_value=False); s.publish_hold=Mock()
        s.airpods_sink=Mock(return_value={'index':9})
        self.target=Mock(owner=':1.5'); self.target.name='org.mpris.MediaPlayer2.firefox'
        s.bus=Mock(owner=Mock(return_value=':1.5'), prop=Mock(return_value='Paused'))
        return s

    def play(self, s, steps, rows=(), paused=False):
        with patch.object(m,'nodes',return_value=list(rows)), patch.object(m,'player_track',return_value='t'), \
             patch.object(m.media,'apply') as apply, patch.object(m.GLib,'timeout_add') as later:
            for now, source in steps:
                s.routing.source=source; s.return_borrowed(now)
                if paused and source==(b'iphone',2) and s.borrowed and not s.borrowed['paused']:
                    s.note_paused(self.target, now)
        return apply, later

    game=({'sink':9,'corked':False,'mute':False},)
    short=[(10,(b'fedora',2)),(11,(b'iphone',2)),(12,(b'iphone',0)),(13,(b'iphone',0)),(15,(b'iphone',0))]

    def test_short_sound_returns_live_stream_once(self):
        s=self.session(); apply,later=self.play(s,self.short+[(16,(b'iphone',0))],self.game)
        s.routing.command.assert_called_once_with(s.bus, True)
        later.assert_called_once_with(500, s.restart_output); apply.assert_not_called()

    def test_resumes_only_the_player_it_paused(self):
        s=self.session(); apply,_=self.play(s,self.short,paused=True)
        self.assertEqual([c.args[1] for c in apply.call_args_list],['play'])

    def test_iphone_keeps_long_playback_calls_and_chosen_output(self):
        long=[(10,(b'fedora',2)),(11,(b'iphone',2)),(40,(b'iphone',2)),(41,(b'iphone',0)),(45,(b'iphone',0))]
        call=[(10,(b'fedora',2)),(11,(b'iphone',2)),(12,(b'iphone',1)),(13,(b'iphone',0)),(16,(b'iphone',0))]
        idle=[(1,(b'fedora',2)),(30,(b'iphone',2)),(31,(b'iphone',0)),(35,(b'iphone',0))]
        for name,steps,other in (('long',long,False),('call',call,False),('fedora was silent',idle,False),
                                 ('other output',self.short,True)):
            s=self.session(); s.other_output_chosen.return_value=other
            self.play(s,steps,self.game)
            s.routing.command.assert_not_called()


class StalledPlayer(unittest.TestCase):
    def run_case(self, state='SUSPENDED', role='roleless', streams=1, player='Playing', pid=7):
        s=m.Session.__new__(m.Session)
        target=Mock(state=player, owner=':1.5')
        target.name='org.mpris.MediaPlayer2.firefox'
        s.airpods_sink=Mock(return_value={'index':9,'state':state})
        s.observe_intent_targets=Mock(return_value=[target])
        s.bus=Mock(call=Mock(return_value=(pid,)), owner=Mock(return_value=':1.5'))
        row={'corked':False,'mute':False,'sink':9}
        with patch.object(m,'nodes',return_value=[row]*streams), \
             patch.object(m.subprocess,'check_output',return_value=b'[]'), \
             patch.object(m,'stream_identity',return_value=(('stream','1','7',role),'running','suspended')):
            return s.stalled_player() is target

    def test_only_an_unambiguous_stalled_stream_is_paused(self):
        self.assertTrue(self.run_case())
        self.assertTrue(self.run_case(state='error'))
        for change in ({'state':'RUNNING'},{'role':'game'},{'streams':2},{'player':'Paused'},{'pid':8}):
            self.assertFalse(self.run_case(**change), change)


class StalledRetry(unittest.TestCase):
    def session(self):
        s=m.Session.__new__(m.Session)
        self.target=Mock(state='Playing', owner=':1.5')
        self.target.name='org.mpris.MediaPlayer2.firefox'
        s.observe_intent_targets=Mock(return_value=[self.target])
        s.stalled_player=Mock(return_value=None)
        s.routing=Mock(peer=b'iphone', source=(b'iphone',2))
        s.blocked=Mock(return_value=False); s.pair=Mock(return_value=(True,True))
        s.ring=None; s.bus=Mock()
        s.expect_stall(100)
        return s

    def test_pause_happens_once_output_stops(self):
        s=self.session()
        with patch.object(m.media,'apply') as apply:
            s.pause_stalled(101); apply.assert_not_called()
            s.stalled_player.return_value=self.target
            s.pause_stalled(102); s.pause_stalled(103)
        apply.assert_called_once()

    def test_no_pause_after_restart_return_or_timeout(self):
        for case in ('restarted','returned','late'):
            s=self.session()
            with patch.object(m.media,'apply') as apply:
                if case=='restarted':
                    self.target.state='Paused'; s.pause_stalled(101); self.target.state='Playing'
                if case=='returned':
                    s.routing.source=(b'fedora',2)
                s.stalled_player.return_value=self.target
                s.pause_stalled(120 if case=='late' else 102)
            apply.assert_not_called()


if __name__=='__main__':
    unittest.main()
