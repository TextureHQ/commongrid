import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * Utility Reliability
 *
 * Distribution reliability indices each utility reports on the EIA-861
 * Reliability schedule: one row per utility, state, data year and reporting
 * standard. Utilities that serve several states report each state separately.
 *
 * SAIDI is minutes of interruption per customer per year, SAIFI is
 * interruptions per customer per year, and CAIDI is minutes per interruption
 * (SAIDI / SAIFI). Each is reported with and without major event days (MED).
 * The loss-of-supply-removed figures exist only under the IEEE standard.
 *
 * Rows are keyed by the EIA utility number and join to utilities.eia_id, so a
 * utility added to the registry later picks up its history without a re-sync.
 */
export const utilityReliability = pgTable(
  "utility_reliability",
  {
    /** EIA utility number — join key to utilities.eia_id */
    eiaId: text("eia_id").notNull(),
    state: text("state").notNull(),
    dataYear: integer("data_year").notNull(),
    /** 'ieee' (IEEE 1366) | 'other' */
    standard: text("standard").notNull(),

    saidiWithMed: doublePrecision("saidi_with_med"),
    saifiWithMed: doublePrecision("saifi_with_med"),
    caidiWithMed: doublePrecision("caidi_with_med"),

    saidiWithoutMed: doublePrecision("saidi_without_med"),
    saifiWithoutMed: doublePrecision("saifi_without_med"),
    caidiWithoutMed: doublePrecision("caidi_without_med"),

    /** With major event days, loss of supply removed. IEEE standard only. */
    saidiLossOfSupplyRemoved: doublePrecision("saidi_loss_of_supply_removed"),
    saifiLossOfSupplyRemoved: doublePrecision("saifi_loss_of_supply_removed"),
    caidiLossOfSupplyRemoved: doublePrecision("caidi_loss_of_supply_removed"),

    /** Customers the indices are calculated over */
    customerCount: integer("customer_count"),
    highestDistributionVoltageKv: doublePrecision("highest_distribution_voltage_kv"),
    outagesRecordedAutomatically: boolean("outages_recorded_automatically"),

    /** Other standard only */
    inactiveAccountsIncluded: boolean("inactive_accounts_included"),
    /** Other standard only: 'L' under 1 minute | 'F' 5 minutes or less | 'O' other */
    momentaryInterruptionDefinition: text("momentary_interruption_definition"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.eiaId, table.state, table.dataYear, table.standard] }),
    index("idx_utility_reliability_data_year").on(table.dataYear),
    check("utility_reliability_standard_check", sql`${table.standard} IN ('ieee', 'other')`),
  ]
);

export type UtilityReliabilitySelect = typeof utilityReliability.$inferSelect;
export type UtilityReliabilityInsert = typeof utilityReliability.$inferInsert;
