-- Persist completed cross-database handoffs. Pending work is bounded per sweep.
ALTER TABLE resource_mutations ADD COLUMN retirement_applied INTEGER NOT NULL DEFAULT 0;
CREATE INDEX resource_mutations_retirement_pending ON resource_mutations(created_at,owner_id,mutation_id)
WHERE retirement_applied=0 AND json_extract(request,'$.payload.kind')='battle'
AND json_extract(request,'$.payload.status')='finished';
CREATE INDEX resource_mutations_battle_finish ON resource_mutations(owner_id,resource_id,created_at)
WHERE json_extract(request,'$.payload.kind')='battle'
AND json_extract(request,'$.payload.status')='finished';
