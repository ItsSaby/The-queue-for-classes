import {createClient} from '@libsql/client/web'
export function connect(){
  const client=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN})
  return {
    async query(sql,args=[]){return (await client.execute({sql,args})).rows},
    batch(statements){return client.batch(statements.map(([sql,args])=>({sql,args})),'write')},
    close(){client.close()}
  }
}
