-- The repeating entries job's mark on a rule whose count is used up (spy4x/pursekin#326).
--
-- `recurring_rules.ended_version` is the rule's `version` when the job made it through its last
-- occurrence. The job no longer reads a rule whose mark equals its version, so a used-up rule is not
-- read and moved forward every day forever. Every edit of the rule raises its version, which lifts
-- the mark by itself: an edit that adds occurrences makes the rule due again. NULL until then.

ALTER TABLE recurring_rules ADD COLUMN ended_version INT4;
