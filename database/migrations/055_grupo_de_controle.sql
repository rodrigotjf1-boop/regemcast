-- 055_grupo_de_controle.sql
--
-- Plano de conversao, F5: o grupo de controle — uma parte do publico (10%) que
-- NAO recebe a campanha, para medir quanto ela vende A MAIS (quem recebeu x
-- quem nao recebeu, na mesma janela). Opcional, desligado.
--
-- 1. campanha.controle_percentual: quanto do publico ficou de fora; NULL = sem
--    grupo de controle.
-- 2. campanha_controle: quem ficou de fora, por campanha. Tabela PROPRIA (e nao
--    uma situacao nova em campanha_destinatario): quem esta aqui nunca entra na
--    fila de envio, e nada do envio, das contagens, do custo nem da porta MCP
--    precisa saber dela. Sorteado na montagem, de uma vez, pelo servidor.
--    Some com a campanha (cascade); o contato apagado sai junto.
--
-- RLS ligada na mesma migration. Idempotente.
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

-- ------------------------------------------------ 1. a parte que fica de fora

alter table campanha add column if not exists controle_percentual smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_campanha_controle_percentual') then
    alter table campanha add constraint ck_campanha_controle_percentual
      check (controle_percentual is null or controle_percentual between 1 and 50) not valid;
    alter table campanha validate constraint ck_campanha_controle_percentual;
  end if;
end $$;

-- ------------------------------------------------ 2. quem ficou de fora

create table if not exists campanha_controle (
  conta_id      uuid not null references conta(id) on delete cascade,
  campanha_id   uuid not null references campanha(id) on delete cascade,
  contato_id    uuid not null references contato(id) on delete cascade,
  telefone_e164 text not null,
  criado_em     timestamptz not null default now(),
  primary key (campanha_id, contato_id)
);

create index if not exists idx_campanha_controle_conta on campanha_controle (conta_id, campanha_id);

select rc_rls_conta('campanha_controle');

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'regemcast_app') then
    execute 'grant select, insert, update, delete on campanha_controle to regemcast_app';
  end if;
end $$;

comment on table campanha_controle is
  'Grupo de controle da campanha (plano de conversao, F5): quem foi sorteado para NAO receber, para comparar as vendas com quem recebeu. Nunca entra na fila de envio.';
