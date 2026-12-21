import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,readFileSync} from 'node:fs'
const dir=new URL('../data/',import.meta.url)
mkdirSync(dir,{recursive:true})
const sql=new DatabaseSync(fileURLToPath(new URL('para.sqlite',dir)))
sql.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
sql.exec('BEGIN IMMEDIATE')
try{
  if(!sql.prepare('PRAGMA user_version').get().user_version){
    for(const name of ['schema.sql','auth.sql']) sql.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'))
    sql.exec('PRAGMA user_version=1')
  }
  if(sql.prepare('PRAGMA user_version').get().user_version<2){
    sql.exec(readFileSync(new URL('../migrations/002_web_push.sql',import.meta.url),'utf8'))
    sql.exec('PRAGMA user_version=2')
  }
  if(sql.prepare('PRAGMA user_version').get().user_version<3){
    sql.exec(readFileSync(new URL('../migrations/003_schedule_notifications.sql',import.meta.url),'utf8'))
    sql.exec('PRAGMA user_version=3')
  }
  if(sql.prepare('PRAGMA user_version').get().user_version<4){
    sql.exec(readFileSync(new URL('../migrations/004_exchange.sql',import.meta.url),'utf8'))
    sql.exec('PRAGMA user_version=4')
  }
  sql.exec('COMMIT')
}catch(error){sql.exec('ROLLBACK');throw error}
export const db={
  query(statement,args=[]){return sql.prepare(statement).all(...args)},
  batch(statements){sql.exec('BEGIN IMMEDIATE');try{const rows=statements.map(([s,a])=>this.query(s,a));sql.exec('COMMIT');return rows}catch(error){sql.exec('ROLLBACK');throw error}}
}
