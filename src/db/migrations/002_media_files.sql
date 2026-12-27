-- The bytes of every uploaded file (each size of an image is one row). See src/lib/storage.js.
CREATE TABLE media_files (
  name text PRIMARY KEY,
  mime text NOT NULL,
  data bytea NOT NULL,
  created_at timestamp(0) NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
);
