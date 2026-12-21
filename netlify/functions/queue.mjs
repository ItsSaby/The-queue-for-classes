import {connect} from '../../server/turso.mjs'
import {api} from '../../server/auth.mjs'
import {dispatch} from '../../server/push-send.mjs'
export const config={path:'/api/*'}
export default async function(request,context){
  const db=connect()
  try{
    const response=await api(request,db,context.ip)
    if(request.method==='POST' && response.ok && /^\/api\/(join|done|mark|lesson|edit-lesson|offer|accept|decline|absent|restore|leave)$/.test(new URL(request.url).pathname)){
      try{
        const scheduleChanged=/^\/api\/(lesson|edit-lesson)$/.test(new URL(request.url).pathname)
        const stopAt=Date.now()+12000
        let count
        do{count=await dispatch(db,{limit:6})}while(scheduleChanged && count===6 && Date.now()<stopAt)
      }catch{console.warn('Push dispatch deferred to scheduler')}
    }
    return response
  }finally{db.close()}
}
