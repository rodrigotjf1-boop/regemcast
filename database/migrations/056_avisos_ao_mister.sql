-- 056_avisos_ao_mister.sql
--
-- Os avisos ao Mister, do Regem (Padrao DMS, secao 15.6; docs/integracoes.md, Regem): o Regemcast
-- conta ao Regem, so em fatos, que uma campanha espera a aprovacao de uma pessoa. Nasce desligado
-- (AVISOS_AO_MISTER=1 na API) e so vale para a conta conectada pelo clique com essa permissao.
--
-- Esta migration:
-- * integracao_regem_mister: o que ja foi mandado por conta (RLS da conta), para repetir de hora em
--   hora, encerrar o que acabou mesmo depois de uma queda da rede, e nao mandar em dobro com duas
--   copias da API no ar. So numeros de pedido, horas e o motivo da parada: nenhum nome, telefone nem
--   segredo. Presa a conexao: desligar o Regem apaga a linha junto.
--
-- Fica fora de integracao_regem porque a linha dela muda de `atualizado_em` a cada gravacao, e e por
-- ele que a fila da leitura se ordena.
--
-- Aditiva e idempotente: pode rodar de novo. Sem `drop`. Com o aviso desligado, nada le a tabela.

set local lock_timeout = '10s';

create table if not exists integracao_regem_mister (
  conta_id       uuid primary key references integracao_regem(conta_id) on delete cascade,
  -- {"lojas": {"<empresa>": {...}}, "abertas": {"<chave>": {...}}, "vez": "...", "vezAte": "..."}
  estado         jsonb not null default '{}'::jsonb,
  atualizado_em  timestamptz not null default now(),
  constraint ck_integracao_regem_mister_estado check (jsonb_typeof(estado) = 'object')
);

comment on table integracao_regem_mister is
  'Os avisos ao Mister (Regem): o que esta aberto la, a espera pedida pelo Regem e a vez da copia da API. Sem nome, telefone nem segredo.';

select rc_rls_conta('integracao_regem_mister');

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'regemcast_app') then
    execute 'grant select, insert, update, delete on integracao_regem_mister to regemcast_app';
  end if;
end $$;

-- Conferencia no MESMO Run: todas as linhas tem de vir com `ok = true`.
select 'tabela integracao_regem_mister, com RLS forcado' as objeto,
       coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c
                  where c.oid = to_regclass(current_schema() || '.integracao_regem_mister')), false) as ok
union all
select 'presa a conexao com o Regem',
       exists (select 1 from pg_constraint
                where conrelid = to_regclass(current_schema() || '.integracao_regem_mister')
                  and confrelid = to_regclass(current_schema() || '.integracao_regem') and confdeltype = 'c');
