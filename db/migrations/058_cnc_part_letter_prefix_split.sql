-- Part numbers with a letter prefix (F84A, H9A, DT1A) were seeded as one whole base with an empty revision. They are
-- base + revision letter like the numeric ones: F84A is part F84, revision A. Split them, keeping each revision row
-- (revision_id, status, sheets, Part Revision links); part numbers don't change (base || revision is the same text).
-- A group is left whole when its letters are clearly different parts rather than revisions, i.e. when:
--   * its revisions have different names (F1A "BH3 S" / F1B "Interior Wall Port", F51A / F51B, F116A / F116B), or
--   * the base it would join already exists as a part (F65 "BH2 S" vs F65A).
-- Statuses are left as they are. The history trigger records every move.
do $$
begin
  perform set_config('hawley.actor', 'migration 058 split letter-prefixed part numbers', true);

  create temporary table letter_split on commit drop as
  select r.revision_id, r.part_base as old_base, left(r.part_base, -1) as new_base, right(r.part_base, 1) as new_revision
    from parts.cnc_part_revisions r
   where r.revision = '' and r.part_base ~ '^[A-Z]+[0-9]+[A-Z]$';

  delete from letter_split s
   where s.new_base in (
           select new_base from letter_split l join parts.cnc_part_revisions r using (revision_id)
            group by new_base having count(distinct lower(trim(r.part_name))) > 1)
      or exists (select 1 from parts.cnc_parts p where p.part_base = s.new_base);

  insert into parts.cnc_parts (part_base, part_name, notes)
  select distinct on (s.new_base) s.new_base, p.part_name, p.notes
    from letter_split s join parts.cnc_parts p on p.part_base = s.old_base
   order by s.new_base, s.new_revision desc;

  update parts.cnc_part_revisions r
     set part_base = s.new_base, revision = s.new_revision
    from letter_split s
   where r.revision_id = s.revision_id;

  delete from parts.cnc_parts p
   where p.part_base in (select old_base from letter_split)
     and not exists (select 1 from parts.cnc_part_revisions r where r.part_base = p.part_base);
end $$;
