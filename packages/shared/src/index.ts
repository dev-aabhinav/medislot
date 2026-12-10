// Public entry point of the shared package. Apps import from
// '@medislot/shared', never from deep file paths, so files here can move freely.
export * from './auth.ts';
export * from './booking.ts';
export * from './health.ts';
export * from './schedule.ts';
export * from './waitlist.ts';
export * from './admin.ts';
export * from './lab.ts';
