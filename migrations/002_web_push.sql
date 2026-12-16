-- Apply once to the existing Turso database. All existing queue tables are preserved.
CREATE TABLE IF NOT EXISTS push_devices (
 id TEXT PRIMARY KEY, student TEXT NOT NULL REFERENCES profiles(id), endpoint TEXT UNIQUE,
 p256dh TEXT, auth TEXT, enabled_at INTEGER NOT NULL DEFAULT 0,
 position INTEGER NOT NULL DEFAULT 1, approach INTEGER NOT NULL DEFAULT 1,
 opening INTEGER NOT NULL DEFAULT 1, schedule INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS push_devices_student ON push_devices(student);
CREATE TABLE IF NOT EXISTS push_openings (
 lesson TEXT PRIMARY KEY REFERENCES lessons(id), due INTEGER NOT NULL, announced INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lesson TEXT NOT NULL, student TEXT, kind TEXT NOT NULL, rank INTEGER
);
CREATE TABLE IF NOT EXISTS push_jobs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, lesson TEXT NOT NULL,
 event INTEGER NOT NULL, kind TEXT NOT NULL, rank INTEGER, state TEXT NOT NULL DEFAULT 'ready',
 attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL DEFAULT 0,
 claim TEXT
);
CREATE INDEX IF NOT EXISTS push_jobs_due ON push_jobs(state,available,id);
CREATE INDEX IF NOT EXISTS push_jobs_device ON push_jobs(device,lesson,kind,rank);
CREATE TABLE IF NOT EXISTS push_milestones (
 student TEXT NOT NULL, lesson TEXT NOT NULL, rank INTEGER NOT NULL, event INTEGER NOT NULL,
 PRIMARY KEY(student,lesson,rank)
);
CREATE VIEW IF NOT EXISTS push_ranks AS
 SELECT lesson,student,ticket,row_number() OVER(PARTITION BY lesson ORDER BY ticket) AS rank
 FROM entries WHERE done=0;
-- Bootstrap existing lessons without announcing historical openings. A rerun preserves all markers.
INSERT OR IGNORE INTO push_openings(lesson,due,announced)
 SELECT id,opens,opens<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) FROM lessons;

CREATE TRIGGER IF NOT EXISTS push_new_lesson AFTER INSERT ON lessons BEGIN
 INSERT INTO push_openings VALUES(NEW.id,max(NEW.opens,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)),0);
END;
CREATE TRIGGER IF NOT EXISTS push_edit_lesson AFTER UPDATE ON lessons
WHEN OLD.title<>NEW.title OR OLD.starts<>NEW.starts OR OLD.ends<>NEW.ends OR OLD.opens<>NEW.opens BEGIN
 UPDATE push_openings SET due=max(NEW.opens,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
 WHERE lesson=NEW.id AND announced=0 AND OLD.opens<>NEW.opens;
 INSERT INTO push_events(lesson,kind) VALUES(NEW.id,'schedule');
END;
CREATE TRIGGER IF NOT EXISTS push_on_open AFTER UPDATE OF announced ON push_openings
WHEN OLD.announced=0 AND NEW.announced=1 BEGIN
 INSERT INTO push_events(lesson,kind) VALUES(NEW.lesson,'opening');
END;
CREATE TRIGGER IF NOT EXISTS push_enter AFTER INSERT ON entries WHEN NEW.done=0 BEGIN
 INSERT INTO push_events(lesson,student,kind,rank)
 SELECT lesson,student,'rank',rank FROM push_ranks WHERE ticket=NEW.ticket AND rank IN(1,3);
END;
CREATE TRIGGER IF NOT EXISTS push_move AFTER UPDATE OF done ON entries WHEN OLD.done<>NEW.done BEGIN
 DELETE FROM push_jobs WHERE lesson=NEW.lesson AND kind IN('position','approach') AND state='ready'
 AND device IN (SELECT id FROM push_devices WHERE student=NEW.student);
 INSERT INTO push_events(lesson,student,kind,rank)
 SELECT lesson,student,'rank',rank FROM push_ranks
 WHERE lesson=NEW.lesson AND (ticket>NEW.ticket OR (ticket=NEW.ticket AND rank IN(1,3)));
END;
CREATE TRIGGER IF NOT EXISTS push_fanout AFTER INSERT ON push_events BEGIN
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
 OR (NEW.kind='schedule' AND d.schedule=1 AND EXISTS(SELECT 1 FROM entries e WHERE e.lesson=l.id AND e.student=d.student))
 OR (NEW.kind='rank' AND l.ends>(julianday('now')-2440587.5)*86400000 AND d.student=NEW.student AND
 (d.position=1 OR (d.approach=1 AND NEW.rank IN(1,3) AND NOT EXISTS
 (SELECT 1 FROM push_milestones m WHERE m.student=d.student AND m.lesson=l.id AND m.rank=NEW.rank)))));
 DELETE FROM push_events WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS push_drop_device AFTER DELETE ON push_devices BEGIN
 DELETE FROM push_jobs WHERE device=OLD.id;
END;
