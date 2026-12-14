CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 64)
);
--> statement-breakpoint
CREATE TABLE lessons (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  starts INTEGER NOT NULL, ends INTEGER NOT NULL, opens INTEGER NOT NULL,
  CHECK(ends > starts AND opens < ends)
);
--> statement-breakpoint
CREATE TABLE entries (
  ticket INTEGER PRIMARY KEY AUTOINCREMENT,
  lesson TEXT NOT NULL REFERENCES lessons(id),
  student TEXT NOT NULL REFERENCES profiles(id),
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
  UNIQUE(lesson,student)
);
