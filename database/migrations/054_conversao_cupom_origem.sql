-- 054_conversao_cupom_origem.sql
--
-- Plano de conversao, F4: saber quem comprou PELA campanha (com o cupom ou pelo
-- link dela), alem de quem comprou depois dela.
--
-- 1. compra.cupons: os codigos dos cupons usados no pedido (no Cardapio Web,
--    discounts[] com category = coupon e coupon_code), normalizados no codigo
--    (maiusculas, sem espacos). NULL = pedido lido antes desta mudanca (nao se
--    sabe); '{}' = lido, sem cupom. As compras do Regem ficam NULL.
-- 2. compra.origem: o customer_origin do pedido (o "Identificador de Origem"
--    do link do cardapio que o cliente usou), como veio, ate 80 caracteres.
-- 3. campanha.rastreio_cupom e campanha.rastreio_origem: o cupom e a origem do
--    link que a campanha divulga, informados na tela. NULL = nenhum (o cupom do
--    botao "copiar codigo" da mensagem vale sozinho).
-- 4. idx_compra_origem: as origens que ja apareceram na conta (a lista para
--    escolher), sem varrer as compras.
--
-- Colunas novas e nulas, sem default (nao reescreve a tabela). As tabelas ja
-- tem RLS. Idempotente.
--
-- Guarda: o Regem tambem tem uma tabela `campanha` (migration 195 dele). Esta
-- migration so roda num banco com tabelas que so o Regemcast tem — colada no
-- projeto errado do SQL Editor, para aqui sem mexer em nada.

do $$
begin
  if to_regclass('public.publico_salvo') is null or to_regclass('public.integracao_cardapioweb') is null then
    raise exception 'Esta migration e do Regemcast e este banco nao e o dele (faltam publico_salvo e integracao_cardapioweb). Confira o projeto no topo do Supabase.';
  end if;
end $$;

alter table compra add column if not exists cupons text[];
alter table compra add column if not exists origem text;
alter table campanha add column if not exists rastreio_cupom text;
alter table campanha add column if not exists rastreio_origem text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_compra_origem_tamanho') then
    alter table compra add constraint ck_compra_origem_tamanho
      check (origem is null or char_length(origem) between 1 and 80) not valid;
    alter table compra validate constraint ck_compra_origem_tamanho;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_compra_cupons_tamanho') then
    alter table compra add constraint ck_compra_cupons_tamanho
      check (cupons is null or cardinality(cupons) <= 10) not valid;
    alter table compra validate constraint ck_compra_cupons_tamanho;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_campanha_rastreio_tamanho') then
    alter table campanha add constraint ck_campanha_rastreio_tamanho
      check ((rastreio_cupom is null or char_length(rastreio_cupom) between 1 and 40)
             and (rastreio_origem is null or char_length(rastreio_origem) between 1 and 80)) not valid;
    alter table campanha validate constraint ck_campanha_rastreio_tamanho;
  end if;
end $$;

create index if not exists idx_compra_origem
  on compra (conta_id, origem)
  where origem is not null;
