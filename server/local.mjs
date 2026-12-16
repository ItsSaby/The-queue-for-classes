import http from 'node:http'
import {readFile} from 'node:fs/promises'
import {extname,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {api} from './auth.mjs'
import {db} from './sqlite.mjs'
const root=fileURLToPath(new URL('../public/',import.meta.url))
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.ttf':'font/ttf','.png':'image/png','.webmanifest':'application/manifest+json'}
const port=Number(process.env.PORT || 3000)
http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost:'+port)
    if(url.pathname.startsWith('/api/')){
      let size=0,chunks=[]
      for await(const c of req){size+=c.length;if(size>8000){res.writeHead(413).end();return}chunks.push(c)}
      const request=new Request(url,{method:req.method,headers:req.headers,body:req.method==='POST'?Buffer.concat(chunks):undefined})
      const response=await api(request,db,req.socket.remoteAddress)
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return
    }
    const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)))
    if(!file.startsWith(resolve(root)+sep)) {res.writeHead(404).end();return}
    const bytes=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream'});res.end(bytes)
  }catch{res.writeHead(404).end()}
}).listen(port,'127.0.0.1',()=>console.log('Откройте http://localhost:'+port))
