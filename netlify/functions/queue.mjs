import {createClient} from '@libsql/client/web'
import {api} from '../../server/auth.mjs'
export const config={path:'/api/*'}
export default async function(request,context){
  const client=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN})
  const db={
    async query(sql,args=[]){return (await client.execute({sql,args})).rows},
    batch(statements){return client.batch(statements.map(([sql,args])=>({sql,args})),'write')}
  }
  try{return await api(request,db,context.ip)}finally{client.close()}
}
