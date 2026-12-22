-- ADR-035 phase 3b-2: per-branch document numbering. Branch sequences carry
-- a branch token in front of the fiscal-year prefix ("BR2-20260101-20261231-"),
-- which no longer fits 20 characters. Widening is backward compatible: the
-- previous release keeps reading and writing its unbranched sequences.
ALTER TABLE `document_sequences` MODIFY `prefix` VARCHAR(40) NOT NULL;
