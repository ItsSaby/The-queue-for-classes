-- Apply after 002, once. The savepoint also works inside the local migration transaction.
SAVEPOINT schedule_notifications;
ALTER TABLE push_devices ADD COLUMN reminder INTEGER NOT NULL DEFAULT 0;
ALTER TABLE push_openings ADD COLUMN reminder_due INTEGER;
UPDATE push_openings SET reminder_due=due-900000
 WHERE announced=0 AND due-900000>=round((julianday('now')-2440587.5)*86400000);

DROP TRIGGER push_new_lesson;
CREATE TRIGGER push_new_lesson AFTER INSERT ON lessons BEGIN
 INSERT INTO push_openings(lesson,due,announced,reminder_due)
 SELECT NEW.id,max(NEW.opens,now_ms),0,
 CASE WHEN NEW.opens-900000>=now_ms THEN NEW.opens-900000 END
 FROM (SELECT round((julianday('now')-2440587.5)*86400000) AS now_ms);
 INSERT INTO push_events(lesson,kind) VALUES(NEW.id,'created');
END;

DROP TRIGGER push_edit_lesson;
CREATE TRIGGER push_edit_lesson AFTER UPDATE ON lessons
WHEN NEW.opens<>OLD.opens BEGIN
 DELETE FROM push_jobs WHERE lesson=NEW.id AND kind IN ('reminder','rescheduled','schedule');
 -- An opening already fanned out has only unsent/retrying jobs left.
 -- Retain their IDs for worker deduplication, and move them to the new deadline.
 UPDATE push_jobs SET state='ready',claim=NULL,available=NEW.opens
 WHERE lesson=NEW.id AND kind='opening';
 UPDATE push_openings SET due=NEW.opens,reminder_due=CASE
 WHEN NEW.opens-900000>=round((julianday('now')-2440587.5)*86400000) THEN NEW.opens-900000 END
 WHERE lesson=NEW.id;
 INSERT INTO push_events(lesson,kind) VALUES(NEW.id,'rescheduled');
END;
CREATE TRIGGER push_other_lesson_edit AFTER UPDATE ON lessons
WHEN NEW.opens=OLD.opens AND (NEW.title<>OLD.title OR NEW.starts<>OLD.starts OR NEW.ends<>OLD.ends) BEGIN
 INSERT INTO push_events(lesson,kind) VALUES(NEW.id,'schedule');
END;
CREATE TRIGGER push_reminder_tick AFTER UPDATE OF reminder_due ON push_openings
WHEN OLD.reminder_due>=0 AND NEW.reminder_due=-1 BEGIN
 INSERT INTO push_events(lesson,kind) VALUES(NEW.lesson,'reminder');
END;
CREATE TRIGGER push_delete_lesson BEFORE DELETE ON lessons BEGIN
 DELETE FROM push_jobs WHERE lesson=OLD.id;
 DELETE FROM push_openings WHERE lesson=OLD.id;
 DELETE FROM push_milestones WHERE lesson=OLD.id;
 DELETE FROM push_events WHERE lesson=OLD.id;
 DELETE FROM entries WHERE lesson=OLD.id;
END;
DROP TRIGGER push_fanout;
CREATE TRIGGER push_fanout AFTER INSERT ON push_events BEGIN
 -- Keep the newest unsent position/schedule per device; a stale rank loses its place in the outbox.
 DELETE FROM push_jobs WHERE state='ready' AND lesson=NEW.lesson AND
 ((NEW.kind='rank' AND kind IN ('approach','position') AND device IN
   (SELECT id FROM push_devices WHERE student=NEW.student)) OR (NEW.kind='schedule' AND kind='schedule'));
 INSERT INTO push_jobs(device,lesson,event,kind,rank)
 SELECT d.id,NEW.lesson,NEW.id,
 CASE WHEN NEW.kind<>'rank' THEN NEW.kind
      WHEN NEW.rank IN(1,3) AND d.approach=1 AND NOT EXISTS
       (SELECT 1 FROM push_milestones m WHERE m.student=d.student AND m.lesson=NEW.lesson AND m.rank=NEW.rank)
      THEN 'approach' ELSE 'position' END,NEW.rank
 FROM push_devices d JOIN lessons l ON l.id=NEW.lesson JOIN push_openings o ON o.lesson=l.id
 WHERE d.endpoint IS NOT NULL AND (
 (NEW.kind='opening' AND d.opening=1 AND d.enabled_at<=o.due)
 OR (NEW.kind='created' AND d.opening=1)
 OR (NEW.kind='rescheduled' AND d.schedule=1)
 OR (NEW.kind='reminder' AND d.reminder=1 AND d.enabled_at<=l.opens-900000)
 OR (NEW.kind='schedule' AND d.schedule=1 AND EXISTS(SELECT 1 FROM entries e WHERE e.lesson=l.id AND e.student=d.student))
 OR (NEW.kind='rank' AND l.ends>(julianday('now')-2440587.5)*86400000 AND d.student=NEW.student AND
 (d.position=1 OR (d.approach=1 AND NEW.rank IN(1,3) AND NOT EXISTS
 (SELECT 1 FROM push_milestones m WHERE m.student=d.student AND m.lesson=l.id AND m.rank=NEW.rank)))));
 DELETE FROM push_events WHERE id=NEW.id;
END;
RELEASE schedule_notifications;
