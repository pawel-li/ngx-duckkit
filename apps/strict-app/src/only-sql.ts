// The build of this app has a budget: `sql` must bring nothing of the rest of the library.
import { sql } from 'ngx-duckkit';

console.log(sql`SELECT ${1}`);
