// Imported first by everything that writes a golden. fflate stamps zip entries with local
// time, so the .dmwx bytes follow the machine's time zone unless it is pinned.
process.env.TZ = 'UTC';
