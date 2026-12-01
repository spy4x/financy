-- The day an asset's or a liability's value was last set (spy4x/pursekin#2).
--
-- `account.setValue` moves an asset's or a liability's starting balance so that today's balance is
-- the value the person typed, and stamps this column with that day in the household's time zone.
-- `account.create` of an asset or a liability stamps it too. NULL means the value was never set
-- since this column was added, and on every other kind of account. Additive only: no backfill, no
-- default and no constraint on existing rows.

ALTER TABLE accounts ADD COLUMN value_set_on DATE NULL;
