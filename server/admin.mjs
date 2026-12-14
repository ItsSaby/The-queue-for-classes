import {db} from './sqlite.mjs'
const login=(process.argv[2] || '').trim().toLowerCase()
const rows=db.query('UPDATE accounts SET admin=1 WHERE login=? RETURNING login',[login])
if(!rows.length){console.error('Укажите логин уже зарегистрированного пользователя.');process.exitCode=1}
else console.log('Администратор:',rows[0].login)
