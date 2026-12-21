import {expireOffers} from '../../core/exchange.mjs'
import {connect} from '../../server/turso.mjs'
import {dispatch} from '../../server/push-send.mjs'
export const config={schedule:'* * * * *'}
export default async function(){
  const db=connect()
  try{
    await expireOffers(db)
    const end=Date.now()+18000
    while(Date.now()<end && await dispatch(db)===12){ /* Drain another bounded batch. */ }
  }finally{db.close()}
}
