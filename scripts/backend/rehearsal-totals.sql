-- Aggregate reference totals for a migration rehearsal. Counts only: no row content leaves
-- PostgreSQL. Works before and after the phase 1 migrations (optional objects are probed).
create or replace function pg_temp.rehearsal_totals() returns jsonb language plpgsql as $$
declare
  result jsonb;
  extra jsonb := '{}'::jsonb;
  n bigint;
  j jsonb;
begin
  select jsonb_build_object(
    'users', (select count(*) from auth.users),
    'reserves', (select count(*) from public.reserves),
    'members', (select count(*) from public.reserve_members),
    'products', (select count(*) from public.products),
    'stock_rows', (select count(*) from public.product_stock),
    'stock_sum', (select coalesce(sum(quantity), 0) from public.product_stock),
    'products_at_zero', (select count(*) from public.product_stock where quantity = 0),
    'with_minimum', (select count(*) from public.product_stock where minimum is not null),
    'with_barcode', (select count(*) from public.products where barcode is not null),
    'with_off_image', (select count(*) from public.products where off_image_url is not null),
    'shopping_items', (select count(*) from public.shopping_items),
    'shopping_qty_sum', (select coalesce(sum(quantity), 0) from public.shopping_items),
    'receipts', (select count(*) from private.requests),
    'scan_operations', (select count(*) from private.scan_operations)
  ) into result;

  if to_regclass('private.invitations') is not null then
    execute 'select count(*) from private.invitations' into n;
    extra := extra || jsonb_build_object('invitations', n);
  else
    extra := extra || jsonb_build_object('invitations', null);
  end if;

  if to_regclass('private.product_images') is not null then
    execute 'select count(*) from private.product_images' into n;
  elsif to_regclass('private.product_photos') is not null then
    execute 'select count(*) from private.product_photos' into n;
  else
    n := 0;
  end if;
  extra := extra || jsonb_build_object('photos', n);

  if to_regclass('public.categories') is not null then
    execute $q$select jsonb_build_object(
        'categories', (select count(*) from public.categories),
        'by_category', (select coalesce(jsonb_object_agg(label, n), '{}'::jsonb) from (
          select case when p.category_id is null then '(null)' else coalesce(c.key, 'custom') end as label,
            count(*) as n
          from public.products p left join public.categories c on c.id = p.category_id
          group by 1) g))$q$ into j;
    extra := extra || j;
  else
    execute $q$select jsonb_build_object(
        'categories', null,
        'by_category', (select coalesce(jsonb_object_agg(coalesce(category, '(null)'), n), '{}'::jsonb)
          from (select category, count(*) as n from public.products group by 1) g))$q$ into j;
    extra := extra || j;
  end if;
  if to_regclass('public.shopping_marks') is not null then
    execute 'select count(*) from public.shopping_marks' into n;
    extra := extra || jsonb_build_object('shopping_marks', n);
  end if;
  -- Phase 4: extra barcodes (none right after the cutover) and member first names.
  if to_regclass('public.product_barcodes') is not null then
    execute 'select count(*) from public.product_barcodes' into n;
    extra := extra || jsonb_build_object('extra_barcodes', n);
  end if;
  return result || extra;
end $$;
select pg_temp.rehearsal_totals();
