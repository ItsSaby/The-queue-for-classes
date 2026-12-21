SAVEPOINT exchange_queue;
ALTER TABLE entries ADD COLUMN slot INTEGER;
ALTER TABLE entries ADD COLUMN no_show INTEGER NOT NULL DEFAULT 0 CHECK(no_show IN(0,1));
ALTER TABLE entries ADD COLUMN status_actor TEXT;
UPDATE entries SET slot=ticket;
CREATE INDEX entries_slot ON entries(lesson,slot);
DROP VIEW push_ranks;
CREATE VIEW push_ranks AS SELECT lesson,student,ticket,slot,
 row_number() OVER(PARTITION BY lesson ORDER BY slot,ticket) AS rank
 FROM entries WHERE done=0 AND no_show=0;

CREATE TABLE exchange_offers (
 id TEXT PRIMARY KEY,lesson TEXT NOT NULL,sender TEXT NOT NULL,recipient TEXT NOT NULL,
 sender_slot INTEGER NOT NULL,recipient_slot INTEGER NOT NULL,
 sender_rank INTEGER NOT NULL,recipient_rank INTEGER NOT NULL,
 expires INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',
 CHECK(sender<>recipient),CHECK(status IN('pending','accepted','declined','expired','cancelled'))
);
CREATE UNIQUE INDEX exchange_pair ON exchange_offers(lesson,min(sender,recipient),max(sender,recipient)) WHERE status='pending';
CREATE INDEX exchange_timeout ON exchange_offers(expires) WHERE status='pending';
CREATE VIEW valid_exchanges AS
 SELECT o.id FROM exchange_offers o JOIN push_ranks a ON a.lesson=o.lesson AND a.student=o.sender
 JOIN push_ranks b ON b.lesson=o.lesson AND b.student=o.recipient
 WHERE o.status='pending' AND a.rank=o.sender_rank AND b.rank=o.recipient_rank
 AND a.slot=o.sender_slot AND b.slot=o.recipient_slot;
CREATE TABLE queue_history (
 id INTEGER PRIMARY KEY, lesson TEXT NOT NULL,kind TEXT NOT NULL,actor TEXT,other TEXT,offer TEXT,
 at INTEGER NOT NULL DEFAULT (round((julianday('now')-2440587.5)*86400000))
);
CREATE TABLE queue_notices (
 id INTEGER PRIMARY KEY AUTOINCREMENT,lesson TEXT NOT NULL,student TEXT NOT NULL,
 kind TEXT NOT NULL,offer TEXT,body TEXT NOT NULL,seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX queue_inbox ON queue_notices(student,seen,id);
CREATE TRIGGER private_queue_push AFTER INSERT ON queue_notices BEGIN
 INSERT INTO push_jobs(device,lesson,event,kind)
 SELECT id,NEW.lesson,NEW.id,'notice' FROM push_devices
 WHERE student=NEW.student AND position=1 AND endpoint IS NOT NULL;
END;
CREATE TRIGGER exchange_created AFTER INSERT ON exchange_offers BEGIN
 INSERT INTO queue_history(lesson,kind,actor,other,offer) VALUES(NEW.lesson,'offered',NEW.sender,NEW.recipient,NEW.id);
 INSERT INTO queue_notices(lesson,student,kind,offer,body)
 SELECT NEW.lesson,NEW.recipient,'offered',NEW.id,p.name||' предлагает поменяться местами на пару «'||l.title||'». Ваше место: №'||NEW.recipient_rank||'. Место отправителя: №'||NEW.sender_rank||'.'
 FROM profiles p,lessons l WHERE p.id=NEW.sender AND l.id=NEW.lesson;
END;
CREATE TRIGGER exchange_closed AFTER UPDATE OF status ON exchange_offers WHEN OLD.status='pending' AND NEW.status<>'pending' BEGIN
 INSERT INTO queue_history(lesson,kind,actor,other,offer) VALUES(NEW.lesson,NEW.status,
 CASE WHEN NEW.status IN ('accepted','declined') THEN NEW.recipient END,NEW.sender,NEW.id);
 INSERT INTO queue_history(lesson,kind,actor,other,offer)
 SELECT NEW.lesson,'exchanged',NEW.recipient,NEW.sender,NEW.id WHERE NEW.status='accepted';
 UPDATE queue_notices SET seen=1 WHERE offer=NEW.id AND kind='offered';
 INSERT INTO queue_notices(lesson,student,kind,offer,body)
 SELECT NEW.lesson,p.id,NEW.status,NEW.id,
 CASE NEW.status WHEN 'accepted' THEN 'Обмен местами выполнен' WHEN 'expired' THEN 'Срок предложения истёк'
 WHEN 'declined' THEN 'Предложение обмена отклонено' END||' · '||l.title
 FROM profiles p,lessons l WHERE l.id=NEW.lesson AND NEW.status IN('accepted','declined','expired')
 AND (p.id=NEW.sender OR (p.id=NEW.recipient AND NEW.status<>'declined'));
END;
CREATE TRIGGER exchange_apply AFTER UPDATE OF status ON exchange_offers WHEN OLD.status='pending' AND NEW.status='accepted' BEGIN
 DELETE FROM push_jobs WHERE lesson=NEW.lesson AND kind IN('position','approach')
 AND device IN(SELECT id FROM push_devices WHERE student IN(NEW.sender,NEW.recipient));
 UPDATE entries SET slot=CASE WHEN student=NEW.sender THEN NEW.recipient_slot ELSE NEW.sender_slot END
 WHERE lesson=NEW.lesson AND student IN(NEW.sender,NEW.recipient);
 UPDATE exchange_offers SET status='cancelled' WHERE lesson=NEW.lesson AND status='pending'
 AND (sender IN(NEW.sender,NEW.recipient) OR recipient IN(NEW.sender,NEW.recipient));

END;
DROP TRIGGER push_enter;
CREATE TRIGGER push_enter AFTER INSERT ON entries BEGIN
 UPDATE entries SET slot=max(NEW.ticket,1+coalesce((SELECT max(slot) FROM entries WHERE lesson=NEW.lesson),0))
 WHERE ticket=NEW.ticket;
 INSERT INTO push_events(lesson,student,kind,rank)
 SELECT lesson,student,'rank',rank FROM push_ranks WHERE ticket=NEW.ticket AND rank IN(1,3);
END;
DROP TRIGGER push_move;
CREATE TRIGGER push_move AFTER UPDATE OF done,no_show ON entries WHEN OLD.done<>NEW.done OR OLD.no_show<>NEW.no_show BEGIN
 UPDATE exchange_offers SET status='cancelled' WHERE lesson=NEW.lesson AND status='pending' AND id NOT IN(SELECT id FROM valid_exchanges);
 DELETE FROM push_jobs WHERE lesson=NEW.lesson AND kind IN('position','approach') AND state='ready'
 AND device IN(SELECT id FROM push_devices WHERE student=NEW.student);
 INSERT INTO push_events(lesson,student,kind,rank)
 SELECT lesson,student,'rank',rank FROM push_ranks WHERE lesson=NEW.lesson
 AND (slot>NEW.slot OR (ticket=NEW.ticket AND rank IN(1,3)));
END;
CREATE TRIGGER attendance_changed AFTER UPDATE OF no_show ON entries WHEN NEW.no_show<>OLD.no_show BEGIN
 INSERT INTO queue_history(lesson,kind,actor,other) VALUES(NEW.lesson,CASE NEW.no_show WHEN 1 THEN 'no_show' ELSE 'restored' END,NEW.status_actor,NEW.student);
 INSERT INTO queue_notices(lesson,student,kind,body)
 SELECT NEW.lesson,NEW.student,'no_show','Отмечена неявка · '||title FROM lessons WHERE id=NEW.lesson AND NEW.no_show=1;
END;
CREATE TRIGGER queue_left AFTER DELETE ON entries BEGIN
 UPDATE exchange_offers SET status='cancelled' WHERE lesson=OLD.lesson AND status='pending' AND id NOT IN(SELECT id FROM valid_exchanges);
 INSERT INTO push_events(lesson,student,kind,rank)
 SELECT lesson,student,'rank',rank FROM push_ranks WHERE lesson=OLD.lesson AND slot>OLD.slot AND OLD.no_show=0 AND OLD.done=0;
END;
CREATE TRIGGER cleanup_exchange AFTER DELETE ON lessons BEGIN
 DELETE FROM queue_notices WHERE lesson=OLD.id;
 DELETE FROM exchange_offers WHERE lesson=OLD.id;
 DELETE FROM push_jobs WHERE lesson=OLD.id;
END;
RELEASE exchange_queue;
