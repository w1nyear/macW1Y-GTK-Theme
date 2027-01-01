# Standalone HD argument gate must reject before bus or stdin.
import os,subprocess,sys
binary=sys.argv[1]
sets=[
 ['--phone-advisory','--return-shortcut'],
 ['--phone-advisory','--local-idle-view','--notice-release'],
 ['--local-connect'],['--local-release'],['--local-active-transfer'],['--manual-return-resume','--local-active-transfer','--local-connect'],['--proposal-review'],
 ['--provider-readback','--provider-interactive-control','--managed-interactive-provider'],
 ['--provider-readback','--provider-readback-events','--managed-readback-events-provider'],
 ['--provider-readback','--provider-readback-events','--lab-provider-ear-session','--managed-ear-session-provider'],
 ['--provider-readback','--provider-readback-events','--provider-graph-evidence'],
 ['--provider-readback'],['--provider-hd-trial'],
]
env=dict(os.environ,DBUS_SESSION_BUS_ADDRESS='unix:path=/nonexistent/airpods-test-only',DBUS_SYSTEM_BUS_ADDRESS='unix:path=/nonexistent/airpods-test-only')
for hd in ('--provider-hd-trial','--managed-hd-trial-provider'):
 for other in sets+[['--managed-hd-trial-provider']]:
  p=subprocess.run([binary,'daemon',hd,*other],env=env,input=b'',capture_output=True,timeout=5)
  assert p.returncode==2 and b'Usage:' in p.stderr,(hd,other,p.returncode,p.stderr)
for incomplete in ([],['--local-connect'],['--local-active-transfer']):
 p=subprocess.run([binary,'daemon','--manual-return-resume',*incomplete],env=env,input=b'',capture_output=True,timeout=5)
 assert p.returncode==2 and b'Usage:' in p.stderr
print('HD standalone and managed HD reject all local/handback/old/other modes, and incomplete manual handback rejects before bus')
