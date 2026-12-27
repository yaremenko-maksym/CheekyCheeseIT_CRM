import { type SQL, sql } from 'drizzle-orm'

/**
 * The `source_id` assignment of an UPDATE on `job_source_records` whose record the source
 * `listedBy` has just listed. The owner (`source_id`) judges the record's absence by its own runs.
 * An owner that is collected keeps the record. A record whose owner was deleted, switched off,
 * paused or retired would be judged by nobody and stay open until the retention limit, so it
 * passes to the source that lists it (backlog 346).
 */
export const ownerAfterListing = (listedBy: string): SQL =>
  sql`source_id = CASE WHEN EXISTS (SELECT 1 FROM job_sources o
                                     WHERE o.id = source_id AND o.enabled AND o.admin_state = 'ACTIVE')
                       THEN source_id ELSE ${listedBy}::uuid END`
