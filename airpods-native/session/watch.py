import session as m
s=m.Session.__new__(m.Session)
s.radio,s.address=(m.STATE/'automatic-pair').read_text().split()
s.system=m.Gio.bus_get_sync(m.Gio.BusType.SYSTEM)
s.pair()
s.scanning=s.adapter
s.proximity=m.subprocess.Popen([str(m.STATE/'paired-proximity'),'--paired-proximity'],stdin=-1,stdout=-1,text=True)
s.last_match=m.time.monotonic()+200
s.case=m.CaseOpen()
s.battery=lambda *args:None
s.system.signal_subscribe(m.BLUE,m.PROPS,'PropertiesChanged',None,m.DEVICE,m.Gio.DBusSignalFlags.NONE,s.changed)
s.system.signal_subscribe(m.BLUE,'org.freedesktop.DBus.ObjectManager','InterfacesAdded',None,None,m.Gio.DBusSignalFlags.NONE,s.added)
def report(now,info):
 print(m.time.strftime('%T'),info,flush=True)
s.observe_activity=report
def sample():
 print(m.time.strftime('%T'),[x['state'] for x in m.nodes('sinks') if s.address.replace(':','_') in x['name']],flush=True)
 return True
loop=m.GLib.MainLoop()
m.GLib.timeout_add_seconds(3,sample)
m.GLib.timeout_add_seconds(100,loop.quit)
loop.run()
