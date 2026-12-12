import { pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";

import { peopleWithRemoved, personRole } from "./core";

export const personRoles = pgTable(
  "person_roles",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    role: personRole("role").notNull(),
  },
  (table) => [primaryKey({ columns: [table.personId, table.role] })],
);
