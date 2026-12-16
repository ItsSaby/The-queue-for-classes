import {connect} from '../../server/turso.mjs'
import {api} from '../../server/auth.mjs'
import {dispatch} from '../../server/push-send.mjs'
export const config={path:'/api/*'}
export default async function(request,context){
  const db=connect()
  try{
    const response=await api(request,db,context.ip)
    if(request.method==='POST' && response.ok && /^\/api\/(join|done|mark|lesson|edit-lesson)$/.test(new URL(request.url).pathname)){
      try{await dispatch(db,{limit:6})}catch{console.warn('Push dispatch deferred to scheduler')}
    }
    return response
  }finally{db.close()}
}
