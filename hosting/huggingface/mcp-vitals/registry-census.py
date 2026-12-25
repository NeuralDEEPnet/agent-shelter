# The registry sample behind census.json. Needs registry.json: every page of registry.modelcontextprotocol.io/v0/servers?version=latest as {"servers": [...]}.
#   python3 registry-census.py pkg 1 ; python3 registry-census.py rem 1
import json,random,asyncio,urllib.parse,sys,time,collections
import subprocess,concurrent.futures as cf
P=json.load(open('registry.json'))['servers']
A=[x['server'] for x in P if x['_meta']['io.modelcontextprotocol.registry/official']['status']=='active']
random.seed(20261224)
pk=[(s['name'],p['registryType'],p['identifier'],p.get('version')) for s in A for p in (s.get('packages') or []) if p.get('registryType') in('npm','pypi')]
rm=[(s['name'],r.get('type'),r['url']) for s in A for r in (s.get('remotes') or []) if r.get('url','').startswith('https://') and '{' not in r['url']]
print('active',len(A),'npm/pypi entries',len(pk),'remote urls',len(rm), 'hosts',len({urllib.parse.urlparse(r[2]).hostname for r in rm}))
sp=random.sample(pk,1000); sr=random.sample(rm,1000)
INIT=json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mcp-census","version":"1.0"}}})
def curl(url,post=False):
    a=['curl','-sS','-m','12','-o','-','-w','\n@@%{http_code} %{http_connect}','--max-filesize','30000000','-A','mcp-census/1.0']
    if post: a+=['-X','POST','-H','content-type: application/json','-H','accept: application/json, text/event-stream','-d',INIT]
    r=subprocess.run(a+[url],capture_output=True,text=True,errors='replace'); b,_,m=r.stdout.rpartition('\n@@'); 
    try: c,k=m.split()
    except: c,k='000','000'
    return int(c),k,b,r.stderr[-160:]
def pkg(t):
    n,reg,i,v=t
    u=('https://registry.npmjs.org/'+i.replace('/','%2F')+'/latest') if reg=='npm' else f'https://pypi.org/pypi/{i}/json'
    c,k,b,e=curl(u); d=None
    if c==200:
        try: j=json.loads(b); d=bool(j.get('deprecated')) if reg=='npm' else False
        except: c=-1
    return dict(server=n,registry=reg,id=i,code=c,deprecated=d)
def rem(t):
    n,ty,u=t; c,k,b,e=curl(u,True)
    kind='alive'
    if c==0: kind='unreachable' if k!='200' else ('tls-or-timeout')
    elif c in(404,410): kind='gone'
    elif c>=500: kind='5xx'
    return dict(server=n,type=ty,url=u,code=c,connect=k,kind=kind,answered=('"result"' in b and 'protocolVersion' in b),err=e if c==0 else '')
t=time.time(); part=sys.argv[1]
with cf.ThreadPoolExecutor(48) as ex: R=list(ex.map(pkg if part=='pkg' else rem, sp if part=='pkg' else sr))
json.dump(R,open(part+sys.argv[2]+'.json','w'))
print(part,round(time.time()-t),collections.Counter((r['registry'],r['code'],r['deprecated']) for r in R) if part=='pkg' else (collections.Counter(r['kind'] for r in R),sum(r['answered'] for r in R),collections.Counter(r['code'] for r in R)))
