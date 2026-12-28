-- Rollback for 20261228010000_stock_count_partial_scope.
-- Nothing is dropped: the previous code ignores both columns. A partial
-- session created before the rollback keeps only its scoped lines and
-- settles them as before. Deploy the previous application version first.
SELECT 1;
