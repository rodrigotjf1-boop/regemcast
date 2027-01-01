# Integrações — cardápio digital → clientes e compras

Menu **Configuração → Integrações** (`/integracoes`). Liga o Regemcast ao
cardápio digital da loja para trazer a base de clientes **e o histórico de
compras de cada um** — o que a importação de arquivo não traz, e o que permite
separar a base por quem compra mais, quem sumiu, quem pede entrega.

A integração é **só leitura**: nenhum método altera nada na loja do cliente.

| Cardápio | Situação |
| --- | --- |
| Cardápio Web | No ar: clientes (importação) e compras (sincronização contínua). |
| Regem (cardápio próprio, Anota Aí, delivery direto; 99Food com autorização) | Conector pronto deste lado (migration 035). Depende da API de integração do Regem liberar o RegemCast (pedido ao projeto Regem em 30/09/2026). |

Lista só com nome e número (a agenda exportada do celular, uma planilha) não é
integração: entra por **Contatos → Importar** e se organiza em blocos e por DDD.

## Cardápio Web

### Conexão

Hoje, pelo **token da loja** (`X-API-KEY`), que o dono copia no Portal do
Cardápio Web (Configurações → Integrações → API). Conferido na hora
(`GET /merchant`) e guardado cifrado (`INTEGRACOES_CHAVE`). O modo OAuth
(app "Regemcast" na CW App Store) entra quando o app for aprovado — o cadastro
está em [`estudo-cardapioweb-clientes.md`](estudo-cardapioweb-clientes.md) e
precisa das permissões `customers`, `orders` e `store`.

- **Trocar token** (loja já conectada): mesma loja → nada se perde e a busca de
  pedidos retoma de onde parou; **outra** loja → a busca de pedidos volta a
  "não buscadas" (o dono recomeça), para não misturar duas lojas.
- **Desconectar** apaga a credencial e o estado da sincronização. Os contatos e
  as compras que já vieram ficam na base.

### Clientes

A importação lê a base inteira (`GET /merchant/customers`, 50 por página).
Exige a declaração de consentimento do dono (condição da Meta para a empresa
iniciar a conversa). Só entra como contato quem está com o WhatsApp liberado
na loja (`notifications_enabled`); quem desligou entra **descadastrado**, para o
número não voltar por uma planilha depois. Quem já está na base mantém o
cadastro que tinha.

**Depois da importação, o cliente novo entra sozinho** (28/11/2026, ERR-062),
pelas mesmas regras e com a declaração que a importação gravou
(`acrescentarClientes`, em `cardapioweb.saldos.ts` — uma regra para os dois
caminhos):

- **quem pede** por um canal da loja: pela busca de pedidos, a cada 30 min;
- **quem só se cadastrou** (ou só comprou num canal que a busca de pedidos não
  lê): pela leitura de todo dia às 4h, que já passava pela lista inteira e
  antes só atualizava o cashback e os descadastros.

A mesma pessoa não ganha uma segunda linha: quem já está na base, com o
celular com ou sem o 9, não é tocado (V5) — inclusive quem pediu para sair ou
para apagar os dados (o número fica, bloqueado). Só o **Apagar de vez** (em
Bloqueios) tira o número, e aí a pessoa volta na leitura seguinte se ainda
estiver no Cardápio Web; a tela avisa. O cartão "Clientes" conta quantos
entraram depois da importação.

### Compras (pedidos)

Começam sozinhas ao fim da importação de clientes (ou pelo botão **Buscar
pedidos**). Duas fases, com o ponto em que parou guardado no banco — reinício
ou deploy não perde nada:

| Estado | O que acontece |
| --- | --- |
| `parado` | Nada. Ainda não buscadas (ou token de outra loja). |
| `carga` | O histórico dos últimos 3 anos, uma janela de 180 dias por vez, uma página (100 pedidos) por passo. O histórico não traz o cliente: cada pedido ainda não guardado é aberto (`GET /orders/{id}`). |
| `em_dia` | A cada 30 min, os pedidos alterados desde a última consulta (`GET /orders?updated_since=`). **Atualizar agora** antecipa a consulta. |
| `falhou` | O Cardápio Web recusou (token, permissão, consulta). O motivo aparece na tela; **Tentar de novo** recomeça a carga (o que já está guardado não é aberto de novo) e **Trocar token** retoma de onde parou. |

**O que vira compra:** pedido **fechado** (`closed`), de canal próprio da loja,
com telefone. Fica de fora (e é contado em `pedidos_ignorados`): marketplace
(`ifood`, `food99`/`99food`, `keeta`, `aiqfome` — o cliente é do marketplace e o
telefone vem mascarado), pedido sem cliente ou sem telefone, e a compra de quem
**pediu para sair** (opt-out vence, nas duas formas do celular). Pedido
**cancelado**, mesmo depois de fechado, desfaz a compra.

**Contato da compra:** pelo telefone, nas duas formas do celular (com e sem o
9). Cliente que ainda não está na base é buscado no Cardápio Web
(`GET /merchant/customers/{id}`) e entra pelas **mesmas regras** da importação
de clientes — e só se o dono já fez a declaração de consentimento.

**O que fica guardado:** a tabela `compra` (migration `029_compras.sql`), uma
linha por pedido: data, valor em **centavos**, tipo (entrega / retirada / salão),
canal, bairro e os itens resumidos (nome, quantidade, valor — até 30).
Chave única `(conta_id, fonte, id_externo)`: reler é idempotente. Os totais do
contato (`pedidos`, `total_gasto_centavos`, `primeiro_pedido_em`,
`ultimo_pedido_em`, `metricas_origem = 'cardapioweb'`) são refeitos das compras
num comando só, e alimentam os perfis da base. Contato **anonimizado** perde as
compras junto.

### O que as compras alimentam

Em **Contatos**, tudo conta só quem pode receber (sem descadastro), como o disparo:

- **Perfis da base** (Campeões, Fiéis, Em risco…): a regra continua a de
  recência e frequência; cada perfil passa a mostrar **quanto gastou** e o
  **ticket médio** (o "M" do RFM).
- **Públicos pelas compras** (`contato/publicos.ts`, uma definição só para a
  contagem, o filtro da tabela, a lista e os blocos):

  | Público | Regra |
  | --- | --- |
  | VIP | os 10% que mais gastaram (percentil 90 do total gasto, em reais inteiros) |
  | Ticket alto / médio / baixo | os terços do ticket médio (total ÷ pedidos) da própria loja |
  | Um pedido só | 1 pedido, comprado dentro do "ativo" dos perfis — chamar para o segundo |
  | Rumo ao 10º pedido | 9 pedidos |
  | Pedem entrega / Retiram na loja / Consomem no salão | o jeito de comprar mais frequente (empate: o mais recente) |
  | Pedem no café da manhã / no almoço / à tarde / à noite / de madrugada | o período do dia mais frequente nas compras, no fuso da conta (empate: o da compra mais recente) |
  | Já compraram… | comprou o produto pelo menos uma vez (pelo nome, sem ligar para maiúscula) |
  | Bairro | o bairro mais frequente nas entregas, sem ligar para maiúscula |
  | Aniversariantes | o mês da data de nascimento (o Cardápio Web manda) |

  VIP e ticket são **relativos à loja**: uma pizzaria e uma loja de açaí têm
  tickets diferentes, e um corte fixo em reais não serviria às duas.
- Bairro e jeito de comprar ficam guardados no contato (`contato.bairro`,
  `contato.tipo_preferido`, migration 030), refeitos a cada sincronização junto
  com os totais; o resto é calculado na consulta.

### Vendas depois da campanha (plano de conversão, F1 — sem migration)

Plano aprovado pelo dono em 29/11/2026. No detalhe da campanha, o bloco
"Vendas depois da campanha"; na lista, a linha "Vendas em 3 dias". Rotas:
`GET /campanhas/:id/conversao?janela=N` e `GET /campanhas/conversao?janela=N`
(as 100 campanhas da lista numa ida). Regras em `campanha/conversao.regras.ts`,
consultas em `campanha/conversao.consulta.ts`.

- **Quem conta:** cada ENTREGA da campanha (`entregue`/`lida`); a falha não
  entra. O contato é achado pelo telefone nas duas formas do celular, por
  igualdade (`lateral` com as duas formas); a mesma pessoa duas vezes na
  campanha (com e sem o 9) conta uma.
- **A janela** conta da entrega em blocos de **24 h** (o "1º dia" são as 24 h
  depois de a mensagem chegar, não o dia do calendário). Botões: 1º dia, até 3,
  até 5, até 10 dias, e **Personalizar** (1 a 30). Padrão: 3.
- **Último toque:** o pedido vai para a campanha entregue mais recente antes
  dele — também quando a nova foi para a outra forma do celular. O que caiu na
  janela e foi para uma mais nova aparece como aviso (`sobrepostos`).
- **Valor:** o `total` do pedido, como o Cardápio Web o define — inclui a taxa
  de entrega e já desconta os descontos (doc "Consultar detalhes do pedido",
  conferida em 29/11/2026). Pedido cancelado já sai da tabela `compra`. As
  compras do Regem entram do mesmo jeito.
- **Investido** = o que a Meta cobrou pela estimativa da tarifa
  (`custoDaCampanha`; na lista, `custosDasCampanhas`, a mesma conta numa
  consulta só, comparada no teste). **ROAS** = faturamento ÷ investido;
  **ROI** = (faturamento − investido) ÷ investido — sobre o faturamento, não o
  lucro. Moeda da Meta diferente de BRL, sem tarifa ou sem cobrança: o retorno
  não aparece e a tela diz o motivo.
- **Selo** "Vendas do Cardápio Web" (ou do Regem); sem integração de vendas, a
  tela manda ligar em Integrações. A janela ainda aberta e a hora da última
  leitura dos pedidos (a cada 30 min) aparecem.
- **Fases seguintes** (o plano): F3 dicas de intervalo antes de disparar e F4
  cupom e origem do link (seções abaixo); F5 grupo de controle; F6 resultados
  do período.

### Públicos pela conversão (plano de conversão, F2 — sem migration)

Em "Quem recebe → Da base → Montar com regras" (e em Contatos › Públicos
salvos), o grupo de campos **"Conversão (Cardápio Web)"**, em
`contato/regras-do-publico.ts`, mais o **público pronto** "quem recebeu
campanha nos últimos 60 dias" (botão "Usar o público pronto", editável como
qualquer regra).

- **Recebeu campanha** — sim/não, nos últimos N dias (1 a 365; o valor É o
  período). Conta a mensagem que chegou (`entregue`/`lida`), pelo dia no fuso da
  conta: "últimos 60 dias" = de hoje até 60 dias atrás.
- **Comprou depois da campanha** — sim/não, em até N dias (1 a 30; atalhos 1º
  dia, até 3, 5 e 10). **"Não"** só conta a campanha cuja janela já terminou:
  quem recebeu há menos de N dias e não comprou ainda não entra.
- **Comprou com o cupom ou o link da campanha** (F4b, `conv_rastreio`) — como
  o de cima, mas o pedido tem de ter o cupom ou a origem do link da campanha
  (a conta de "Pela campanha", seção F4a abaixo), sem o último toque. Só as
  campanhas que TÊM cupom ou link entram — também no "não", para quem recebeu
  uma campanha sem cupom não cair nele à toa.
- **Dias até comprar depois da campanha** — o dia (bloco de 24 h) do primeiro
  pedido; só quem comprou em até 30 dias tem o dado.
- **Escopo** (os três de pedido): as campanhas dos últimos N dias (`periodo`,
  padrão 60) ou **uma campanha só** (`campanha`, o id — só campanha já
  disparada desta conta; o servidor recusa rascunho e campanha de outra conta,
  e o público salvo cuja campanha deixou de valer mostra o problema). A frase da
  regra leva o nome da campanha.
- **A mesma conta da F1:** primeira entrega de cada campanha, as duas formas do
  celular por igualdade, janela em blocos de 24 h e último toque. O
  `conversao-do-publico.pg.spec.ts` confere que "comprou em até N dias depois
  da campanha X" tem o tamanho do "Compraram" da campanha X, em N = 1, 3, 5, 10
  e 30.
- **Contrato:** `periodo` (inteiro 1–365) e `campanha` (uuid) entram no
  `RegraDoPublicoDto` — o `ValidationPipe` com `forbidNonWhitelisted` recusaria
  o campo sem decorador (`regra-do-publico.dto.spec.ts`).

### Antes de disparar (plano de conversão, F3 — sem migration)

No detalhe da campanha em **rascunho** ou **pausada**, o quadro "Antes de
disparar", logo abaixo do aviso da saúde da conta. Rota
`GET /campanhas/:id/antes-de-disparar` (400 para a campanha que já saiu). Só
lê; as dicas são **regras fixas, sem IA e sem custo** (decisão D6), em
`campanha/antes-de-disparar.regras.ts`; as leituras em
`campanha/antes-de-disparar.consulta.ts` e `ritmoDaConversao`
(`conversao.consulta.ts`). A tela só escreve e põe o link.

- **Quem conta:** os `pendente` da campanha (quem ainda vai receber).
- **Recebeu marketing nas últimas 24 h, em 3 e em 7 dias:** a MESMA regra do
  descanso no envio (`recebeuMarketingRecente`) — outra campanha de marketing
  (ou sem categoria gravada), enviada, entregue ou lida, pelo `enviada_em`, em
  blocos de 24 h; a que está saindo agora conta como agora; falha não conta; as
  duas formas do celular. O teste com Postgres compara as duas em 1, 2, 3, 5, 7
  e 10 dias.
- **Quantos o descanso tira:** o descanso DESTA campanha (copiado da conta ao
  montar). Sem descanso (liberado ao montar, ou a conta estava em 0), a dica
  conta quem recebeu nos últimos dias do descanso da conta (3, se ela também
  está em 0).
- **Ritmo de compra da loja:** a conta da F1 (último toque, 24 h), só com as
  mensagens que saíram nos últimos 60 dias e foram entregues há 10 dias ou mais
  (a janela inteira já passou). O dia em que os pedidos acumulados chegam a 8
  em cada 10 → **intervalo sugerido = esse dia + 1**. Com menos de 20 pedidos o
  ritmo não se afirma; sem fonte de vendas, a dica manda ligar o Cardápio Web.
  Quem recebeu dentro do intervalo e o descanso não tira vira atenção — no
  rascunho, com o caminho para deixar de fora ("Recebeu campanha" — não, nos
  últimos N dias, da F2).
- **131049** (limite de marketing por pessoa): quem do público teve uma
  mensagem segurada nas últimas 24 h (a Meta pede esperar ao menos 24 h antes
  de mandar de novo — "Per-user marketing template limits", conferida em
  30/11/2026; o limite é adaptativo, pelo quanto a pessoa lê e pelo volume da
  caixa dela) e a taxa da conta: o marketing aceito nos últimos 30 dias × o
  segurado (a falha pelo aviso de entrega mantém o `enviada_em`).
- **Qualidade do número:** a do número pronto (`registrado`); com mais de um, a
  PIOR — o envio pega qualquer um. Textos da tela do WhatsApp e de Regras.
- **Desempenho:** uma consulta para o público inteiro; cada pessoa pelo índice
  `(conta_id, telefone_e164)` nas duas formas. A campanha entra por `left
  join`, que fixa essa ordem: com `join`, antes de as estatísticas da tabela
  `campanha` serem atualizadas, o plano lia o índice da campanha uma vez por
  campanha da conta para cada pessoa (2.000 pessoas × 11 campanhas = 0,8 s,
  contra 0,1 s; medido com EXPLAIN ANALYZE como `regemcast_app`). O teste com
  Postgres confere o plano (no máximo uma leitura do índice do telefone por
  forma do celular de cada pessoa).

### Pela campanha: cupom e origem do link (plano de conversão, F4a — migration 054)

"Compraram" conta quem comprou DEPOIS da campanha; o cupom e o link dizem quem
comprou POR CAUSA dela. Regras em `common/rastreio.ts` (uma normalização para o
pedido e para a campanha), `campanha/conversao.regras.ts`
(`rastreioDaCampanha`) e `campanha/conversao.consulta.ts` (`pelaCampanha`,
`origensDoLink`).

- **No pedido** (`GET /orders/{id}`, doc "Consultar detalhes do pedido",
  conferida em 01/12/2026): `discounts[]` com `category = coupon` e
  `coupon_code` → `compra.cupons` (os códigos sem espaço, em maiúsculas, sem
  repetir, até 10; o cupom aplicado sozinho não tem código); `customer_origin`
  (texto livre, "diferentes versões do link do cardápio digital", ex. `insta`)
  → `compra.origem`, como veio. `NULL` em `cupons` = pedido lido antes da 054
  (não se sabe); `{}` = lido, sem cupom. As compras do Regem ficam `NULL`.
  **Não há releitura dos pedidos antigos** (a API tem limite): conta a partir da
  054, e a tela diz quantos pedidos da janela foram lidos antes.
- **A origem do link na loja:** Cardápio Web → menu lateral **Ver meus links** →
  **Catálogo Web** → **Identificador de Origem** → **+** ("Nome da origem do
  pedido", "Parâmetro do link", "Código do identificador") → **Salvar**, e o
  link copiado vai na bio, no WhatsApp, no anúncio (ajuda oficial
  "Identificador de Origem", lida em 01/12/2026). A ajuda NÃO diz qual dos
  textos chega em `customer_origin`: por isso a campanha escolhe a origem entre
  as que **já apareceram nos pedidos** (`GET /campanhas/origens-do-link`, 90
  dias, a mais usada primeiro) — ou digita. A digitada vira a grafia de uma
  origem conhecida se for a mesma sem ligar para maiúsculas (comparada no
  código, V52); o banco compara por igualdade.
- **Na campanha:** `rastreio_cupom` e `rastreio_origem`, gravados por
  `PATCH /campanhas/:id/rastreio` (em qualquer situação — só muda a conta das
  vendas; ausente mantém, vazio limpa; auditoria `campanha.rastreio`). Sem
  cupom informado, vale o do botão "copiar código" da mensagem
  (`envio.cupom.codigo`).
- **A conta "pela campanha"** (no bloco "Vendas depois da campanha", campo
  `rastreio` de `GET /campanhas/:id/conversao`): os pedidos de quem RECEBEU, na
  janela, com o cupom OU a origem — a mesma atribuição da F1 (primeira entrega,
  duas formas do celular, 24 h), **sem o último toque**: o cupom e o link são
  prova. O que também cai numa campanha entregue depois é contado à parte
  (`tambemEmOutra`); pedido com o cupom de quem não recebeu não conta.
- **Calibração (V36):** os exemplos da documentação vêm com `customer_origin:
  null`. Depois do deploy, a lista de origens mostra o texto real que o
  Cardápio Web manda; conferir na primeira loja com um Identificador de Origem.
- **F4b (sem migration):** a regra "Comprou com o cupom ou o link da campanha"
  no Montar com regras (seção F2 acima). O contexto das regras
  (`contextoDasRegras`, com as regras) carrega o cupom e a origem de cada
  campanha já disparada pela MESMA `rastreioDaCampanha` e os passa como
  parâmetros (`values`); sem essa lista o SQL recusa — nunca "ninguém" calado.
  O teste com Postgres confere que "sim" da campanha X = as pessoas de "Pela
  campanha" da X (V74), e a lista do público salvo conta com a regra.

### Grupo de controle (plano de conversão, F5 — migration 055)

"Compraram" conta quem comprou depois da campanha — inclusive quem compraria
de qualquer jeito. O grupo de controle separa o que ela trouxe A MAIS. Regras
em `campanha/controle.regras.ts`; a conta em `conversao.consulta.ts`
(`vendasDoControle`).

- **Opcional e desligado:** "Guardar 10% do público como grupo de controle" no
  "Montar campanha" (`grupoDeControle` em criar e editar; a porta MCP e o app
  não mandam = sem grupo). Só lista ou público da base (números digitados não
  são contatos: 400), com pelo menos **200 pessoas** no público (recebem +
  controle; com menos, a diferença seria acaso: 400). No rascunho, ligar ou
  desligar só junto com o público (o sorteio é da montagem); depois de
  disparada, não muda.
- **O sorteio:** na montagem, de uma vez, no banco: `hashtext(campanha:contato)`
  módulo 100 abaixo de 10 — fixo (montar de novo a mesma campanha dá o mesmo
  grupo), sem depender da ordem. Quem saiu fica fora dos dois; quem está sem
  WhatsApp não vai para o controle (não poderia receber).
- **Tabela própria** `campanha_controle` (RLS na mesma migration): quem está nela
  nunca entra na fila — o envio, as contagens (`total`), o custo, a aprovação do
  teto e a porta MCP não mudam. O resumo da campanha traz `grupoDeControle`
  (`percentual`, `pessoas`).
- **A comparação** (`controle` em `GET /campanhas/:id/conversao`): o grupo é
  contado a partir da PRIMEIRA entrega da campanha, na mesma janela de 24 h,
  com o mesmo último toque de "Compraram" (o pedido com outra campanha entregue
  no meio não conta), o telefone nas duas formas por igualdade. A diferença das
  taxas (quem recebeu: compradores ÷ entregues; controle: compradores ÷
  pessoas), os compradores a mais (a diferença × entregues, nunca negativo) e o
  teste das duas proporções a 95% (|z| ≥ 1,96 → "não é acaso"). Grupo com menos
  de 100 pessoas: a tela avisa.

### Resultados do período (plano de conversão, F6 — sem migration)

Campanhas → **Resultados do período** (`/campanhas/resultados`). Rota
`GET /campanhas/resultados?de=AAAA-MM-DD&ate=AAAA-MM-DD&janela=N`; regras em
`campanha/resultados.regras.ts`.

- **Quais campanhas:** as DISPARADAS no período — pela data do disparo
  (`iniciada_em`) no fuso da conta, os dois dias inclusive (o disparo às 23h30
  de São Paulo é daquele dia). Sem as datas, os últimos 30 dias até hoje (o
  "hoje" do fuso da conta, que o servidor devolve). Até 366 dias; até 500
  campanhas (passou: as 500 mais recentes, e a tela diz). Rascunho nunca.
- **A conta de cada uma:** a MESMA de "Vendas depois da campanha" (F1) na janela
  escolhida (1º dia, até 3, 5, 10) — o teste confere que cada linha é igual à
  da lista (V74). Duas consultas para todas (`totaisDaConversao`,
  `custosDasCampanhas`), nunca uma por campanha.
- **Os totais:** a soma de entregues, compradores (quem comprou depois de duas
  campanhas conta em cada uma), pedidos e faturamento (cada pedido vai para uma
  campanha só, pelo último toque). O investido e o ROAS/ROI só com as campanhas
  de custo conhecido em reais; as outras são contadas e a tela diz.
- **Planilha:** "Baixar planilha" monta o CSV na tela (`lib/planilha.ts`, o
  escritor único do site): `;` e vírgula decimal (o Excel em português abre em
  colunas), BOM UTF-8, aspas em tudo, e texto que começa com `=`, `+`, `-`, `@`,
  tab ou retorno ganha apóstrofo — o nome da campanha nunca vira fórmula.

### Hábitos de compra (Fase 4B, migration 032)

Regras em `contato/habitos.ts`. A migration 032 preencheu quem já tinha compras
com as mesmas regras.

- **Período do dia:** a hora de cada compra é lida no fuso da CONTA
  (`conta.timezone`), nunca no do servidor, que roda em UTC.
  - Os períodos são: madrugada (0h às 6h), café da manhã (6h às 11h), almoço
    (11h às 15h), tarde (15h às 18h) e noite (18h à meia-noite).
  - Fica em `contato.periodo_preferido` o período que mais aparece; empate
    fica com o da compra mais recente.
  - É refeito a cada sincronização e quando a conta troca de fuso
    (`recalcularPeriodosDaConta`, na mesma transação da troca).
- **Produtos:** `contato_produto` guarda um registro por contato e produto.
  - `chave` é o nome em minúsculas, feito pelo `lower()` do banco; `nome` é a
    grafia que o contato mais usou.
  - Também guarda em quantas compras o produto veio e quando foi a última.
  - É refeita junto com os totais: apaga e grava de novo para os contatos
    tocados.
  - Motivo de ser guardada: consultar as compras a cada filtro custava 0,7 s
    numa loja de 100 mil compras com a RLS ligada; pela tabela, 0,04 s.
- **Grafias:** a grafia mostrada é a mais usada, com desempate explícito (a
  mais recente, depois a com inicial maiúscula), nunca `min()` de texto
  (ERR-011).
- **Mais vendidos:** a lista (`GET /contatos/publicos/produtos`) conta quem
  pode receber, exatamente como o público. Clicar numa ficha filtra esse mesmo
  número.
- **Busca de produto:** trata `%` e `_` como letras (`termoDoLike`) e faz a
  minúscula no banco, com a mesma função que fez a `chave`.
- **Favorito:** a linha do contato mostra o produto que veio em mais compras
  (empate: o mais recente) e o período, na coluna "Costuma pedir".
- **Sugestão de horário** (na prévia da campanha, `POST /campanhas/previa`),
  ao montar a campanha:
  - Em que período a lista costuma pedir, contando só quem pode receber.
  - A janela de envio sugerida começa 1 h antes do período e dura 2 h, sem sair
    das 8h às 21h: café 8h–10h, almoço 10h–12h, tarde 14h–16h, noite 17h–19h,
    madrugada 19h–21h.
  - Só há sugestão com pelo menos 20 pessoas com compra na lista e um período
    que reúna 40% delas. Abaixo disso, uma porcentagem engana.
  - "Usar das 17h às 19h" preenche o "Das / Até" da janela, que continua
    editável.
- **Anonimizar** apaga as compras, os produtos, o período e o cashback.
  **Apagar o contato** leva os produtos em cascata.
- **Planilha não passa por cima das compras:** quem tem compras sincronizadas
  tem os totais calculados delas; a planilha só completa e-mail e aniversário.
- Cada público vira lista ("Criar lista com estes contatos") ou blocos
  (`lista_divisao.origem = 'publico'`), como os perfis — e vai direto para a
  campanha em "Quem recebe → Da base" (migration 033, `docs/whatsapp.md`).

### Cashback (Fase 4C, migration 034)

Decisão do dono em 25/09/2026; plano aprovado em 27/09/2026. As regras ficam em:

- `contato/cashback.ts` — o que é saldo válido, o "hoje" da conta e o formato;
- `cardapioweb.regras.ts` — como ler o saldo do cliente;
- `cardapioweb.saldos.ts` — como gravar;
- `campanha/variaveis.ts` e `campanha/cashback-da-fila.ts` — a campanha.

- **O dado:** `cashback_balance` (`number`) e `cashback_expires_at` (`date` ou
  nulo) vêm na lista de clientes e no cliente por id (documentação conferida em
  27/09/2026).
  - A documentação não diz a unidade do saldo. Todo valor em dinheiro da API
    vem em reais com centavos (`total: 103.8` é R$ 103,80, `multipleOf: 0.01`),
    e o saldo é lido assim.
  - Fica em `contato.cashback_centavos` (inteiro), com `cashback_vence_em` e
    `cashback_em` (quando foi lido).
  - **Conferir na primeira loja real com cashback:** o saldo de um cliente aqui
    tem de bater com o painel do Cardápio Web.
  - A página "Listar clientes" mostra, por engano, o exemplo de cupons. O
    schema do cliente não dá exemplo do cashback.
- **Saldo válido:** positivo e não vencido. O dia do vencimento vale inteiro,
  no fuso da conta. É uma definição só (`cashbackValido`), usada pelos
  públicos, pela tabela de Contatos, pelo cartão de Integrações, pela prévia,
  pela montagem e pela conferência do envio.
- **Quem tem o saldo gravado:** só quem pode receber (sem descadastro). Quem
  pediu para sair, ou pediu para apagar os dados, não volta a ter o dado.
- **Como o saldo fica em dia:**
  - a importação grava o saldo de cada página (é a mesma lista);
  - a **leitura diária** (`CardapiowebSaldosJob` + `SaldosCardapiowebService`)
    relê a lista inteira às 4h, no fuso da conta, 50 clientes por consulta:
    - até 5 páginas por passo, com 1,2 s entre elas (cerca de 50 consultas por
      minuto, metade do limite);
    - o ponto em que parou fica no banco (`saldos_pagina`);
    - a próxima leitura fica a pelo menos 6 h (`proximaLeituraSql`);
    - só roda em loja que já concluiu uma importação, e espera a importação e
      a carga do histórico de pedidos (as três dividem o limite da loja);
  - com a loja em dia, a busca de pedidos relê o cliente de cada pedido novo
    (a compra pode ter usado ou gerado saldo);
  - quem tem saldo tem `cashback_em` renovado a cada leitura; sem saldo, a
    linha só é escrita quando o valor muda.
- **Quem sumiu do Cardápio Web:** o saldo positivo que não aparece em duas
  leituras seguidas (36 h antes do início da leitura) sai. A ordem da lista não
  é documentada, e uma página pode "andar" durante a leitura.
- **Cadastro repetido** (o mesmo número em dois clientes): na mesma página,
  vale o maior saldo; empatado, o que vence depois. Em páginas diferentes, vale
  o último lido — limitação conhecida.
- **Quem desligou o WhatsApp no Cardápio Web** depois da importação: a leitura
  diária descadastra (origem `cardapioweb`), como a importação. Só bloqueia,
  nunca desbloqueia. Cliente novo entra pela leitura (ver "Clientes", acima),
  com a auditoria `cardapioweb.clientes_novos` por página.
- **Desconectar**, ou trocar para a chave de outra loja, apaga o cashback da
  conta: sem a conexão, o saldo fica velho.
- **Públicos:**
  - "Têm cashback" — saldo válido;
  - "Cashback vence em até 7 dias" — vence de hoje até hoje + 7.
  - O cartão de Integrações conta do mesmo jeito: só quem pode receber.
- **Campanha:** as variáveis "Saldo do cashback" ("R$ 1.234,50") e "Validade
  do cashback" ("30/09", ou "30/09/2027" quando é de outro ano; sem data, o
  texto reserva). Ver `docs/whatsapp.md`.
- **Erros da leitura:**
  - 429: tenta de novo em 1 min, do mesmo ponto;
  - 5xx ou rede: em 2 min;
  - token recusado ou sem permissão: recomeça na leitura das 4h, ou antes, se
    o token for trocado;
  - erro nosso: em 5 min.
  - O motivo aparece no cartão.

### Limites da API e o ritmo

Conferidos na documentação oficial em 25/09/2026
([histórico](https://docs.cardapioweb.com/api-reference/pedidos/historico-de-pedidos.md),
[consulta de alterados](https://docs.cardapioweb.com/api-reference/pedidos/polling-de-pedidos.md),
[detalhe](https://docs.cardapioweb.com/api-reference/pedidos/consultar-detalhes-do-pedido.md)):

| Rota | Limite por loja | Regras |
| --- | --- | --- |
| `GET /orders/history` | 5 por minuto | Início até **3 anos** atrás; janela de até **6 meses**; 100 por página; só fechados e cancelados; sem o cliente. Fora disso: 400 "Parâmetros inválidos". |
| `GET /orders?updated_since=` | 300 a cada 3 min | `updated_since` de até 24 h, mas devolve só os alterados nas **últimas 8 horas**, tudo de uma vez (sem paginação). |
| `GET /orders/{id}` | 300 a cada 3 min | O pedido inteiro. |
| `GET /merchant/customers` | 300 a cada 3 min | 50 por página, a base inteira; traz o cashback. Documentação conferida em 27/09/2026. |
| `GET /merchant/customers/{id}` | 300 a cada 3 min | Um cliente, com o cashback. |

Daí as regras do código:

- A carga começa **2 dias dentro** do limite de 3 anos (a carga de loja grande
  leva horas, e o limite conta de hoje) e, se ficar parada por dias, recomeça
  dentro dele.
- Consulta parada há **mais de 7 h** (a de alterados só alcança 8 h) vira carga
  a partir de 1 h antes da última consulta.
- Um passo faz no máximo 1 consulta de histórico e abre os pedidos com 650 ms
  entre um e outro (~92 por minuto); o próximo passo da mesma loja sai 15 s
  depois. Nenhuma chamada ao Cardápio Web acontece com transação aberta.
- O job (`CardapiowebPedidosJob`, a cada 15 s) reserva até 8 lojas por volta com
  uma trava no banco (`pedidos_trava_ate`, 5 min) — dois processos nunca cuidam
  da mesma loja, e a trava de processo que caiu vence sozinha. A reserva é uma
  **CTE materializada** (`where id in (select … limit N for update skip
  locked)` reserva mais que N com a RLS ligada). Espera a importação de
  clientes da loja terminar.

### Erros

| Erro | O que acontece |
| --- | --- |
| 429 | Espera 60 s e continua do mesmo ponto. |
| 5xx, rede, tempo esgotado | Espera 120 s e continua. |
| 401, 403 e demais 4xx | Para (`falhou`) com o motivo na tela. |
| 400 numa janela com mais de 1 ano | A janela é pulada (a documentação já disse "1 ano" num lugar e "3 anos" em outro). Numa janela recente, para — é erro de verdade. |
| Erro nosso (banco, código) | Motivo genérico na tela, detalhe no log; tenta de novo em 5 min. |

### Limitação conhecida

Pedido **criado antes** de uma parada de mais de 7 h e **cancelado durante**
ela não é visto pela carga que cobre o buraco (a carga pega os pedidos
**criados** no período). Essa compra continua guardada — só uma carga completa
(**Tentar de novo**, depois de a busca parar) a desfaz. Raro: pedido fechado
raramente é cancelado horas depois.

## Regem

O Regem (o sistema de gestão da loja) é o ponto central: por ele chegam os
clientes e as vendas do **cardápio próprio**, do **Anota Aí**, do **delivery
direto** e das vendas de balcão e mesa com telefone. **Marketplace fica de
fora** (iFood, Keeta, Rappi, Uber Eats, Open Delivery: o número é mascarado e
os termos do marketplace não deixam), com uma exceção opcional: a **99Food**,
só com a autorização do dono (abaixo). Decisões do dono, 30/09/2026.

Código: `backend/src/modules/regem/` (regras sem rede e sem banco em
`regem.regras.ts`, cliente HTTP em `regem.cliente.ts`, o serviço, o job e as
rotas). Tabelas: `integracao_regem` e `integracao_regem_cliente` (migration
`035_integracao_regem.sql`). O contrato do lado de lá é a API de integração do
Regem (`/api/v1/integracao/…`), estendida para o RegemCast.

### Conexão — pela distribuição

A conta liga à **empresa** no Regem (todas as lojas dela). Quem liga é a
**distribuição**, pelo console: emitimos o token de integração (`rgm_it_…`) no
console do Regem e o colamos no console do RegemCast
(`POST /distribuicao/contas/:id/regem`). A loja não copia nada. O token é
conferido na hora (`GET /integracao/loja` — a empresa, as lojas e os escopos),
precisa dos escopos `clientes.ler`, `pedidos.ler` e `clientes.telefone.ler`, e
é guardado cifrado (`INTEGRACOES_CHAVE`). Base da API: `REGEM_API_URL`
(padrão `https://api.dmsregem.com/api/v1`).

- **Token novo da mesma empresa** (trocado, ou com escopo a mais): continua de
  onde parou; parado por recusa, retoma.
- **Outra empresa**: a conexão recomeça do zero — a declaração do dono e a
  autorização da 99 eram sobre a empresa antiga. Os contatos e as compras que
  já vieram ficam.
- **Desligar** (o dono, na tela; ou a distribuição) apaga o token, o andamento
  e a ligação dos clientes do Regem aos contatos. Os contatos e as compras
  ficam.
- `GET /distribuicao/regem` lista as contas ligadas, primeiro as que esperam
  por nós: a 99 autorizada pelo dono e ainda não liberada no token
  (**emitir** outro com `vendas.99food.ler`), ou o contrário (**retirar**).

Na tela: em **Configuração → Integrações**, o cartão **Regem** mostra a
situação, a importação com a declaração do dono, a 99 (com o texto que o
servidor devolve), **Atualizar agora** e **Desligar do Regem**; sem ligação,
ele pede a ligação ao suporte (ou, com o clique ligado, mostra o **Conectar
pelo Regem**, abaixo). No console da distribuição, a aba **Regem** liga uma
conta (conta + token), troca o token, desliga e mostra o que espera por nós.

### Conexão — pelo dono: "Conectar pelo Regem" (migration 050)

Hub DMS, F6, plano "Clique RegemCast → Regem" (15/11/2026; protótipo
`prototipos/clique-empresa-inteira.html` do hub). Com `REGEM_CLIQUE=true`
([`deploy.md`](deploy.md)), o **dono** liga a conta sozinho e o presidente da
empresa autoriza no próprio Regem — ninguém copia token. O contrato é o da
autorização por clique do Regem (`docs/integracao-regemcast.md` de lá, seção
1.1), na variante da **empresa inteira**:

1. **No cartão** (conta ainda não ligada): o dono faz a declaração de sempre
   (os clientes autorizaram receber mensagens) e clica **Conectar pelo Regem**
   (`POST /integracoes/regem/clique`). O servidor empurra o pedido ao Regem com
   o token do DMS ID do RegemCast (RFC 9126: PKCE S256, `state` preso a quem
   começou, a conta com o nome e o CNPJ dela) e devolve a página do Regem. A 99
   só entra no pedido quando o dono já a autorizou aqui. O pedido (só o resumo
   do `state`, o verificador cifrado e a declaração) vale 10 minutos e uma vez
   (`integracao_regem_pedido`).
2. **No Regem:** o presidente vê "O RegemCast quer ler os clientes e as compras
   da sua empresa", a empresa inteira (as lojas de hoje e as que abrirem
   depois), o que ele lê e não pode, e confirma com a senha.
3. **A volta** (`/integracoes/regem/volta` → `POST /integracoes/regem/clique/volta`):
   o servidor confere o `iss` do Regem (RFC 9207) e o `state`, gasta o pedido,
   troca o código pela **ligação da empresa** (`dms_lg_regem_…`, uma só, sem
   loja), confere a empresa por ela (`GET /integracao/loja`, as mesmas leituras
   necessárias do token) e grava como o console grava, na mesma coluna e
   cifrada (`origem = 'clique'`). Com a declaração do passo 1, a **primeira
   importação começa sozinha**. O presidente recusou: nada muda.

- **Lendo:** `Authorization: Bearer <token do DMS ID>` + `DMS-Ligacao`; no 401,
  pede outro token ao DMS ID e tenta uma vez mais. Vale "o que a empresa
  autorizou E o que o token do DMS ID tem".
- **A conta já ligada pela chave do console:** o cartão oferece **Conectar pelo
  Regem**; a ligação troca o token (o Regem revoga o antigo na troca) e a
  leitura continua de onde parou (o cursor é da empresa). Sem declaração nova.
- **A ligação sem as leituras** (o DMS ID ainda não libera ao RegemCast o que o
  presidente autorizou): é revogada no Regem e nada é guardado; a conta lê que
  falta liberar e fala com o suporte.
- **A 99 depois:** o dono autoriza aqui e usa **Conectar de novo pelo Regem**;
  o pedido leva a 99 e o presidente a liga na página do Regem.
- **Desligar** (aqui) revoga a ligação também no Regem
  (`POST /integracao/autorizacao/revogar`, melhor esforço). O presidente pode
  revogar no Regem, em Configurações › Aplicativos conectados: a leitura
  seguinte volta 401 e o cartão diz para conectar de novo.

### Os avisos ao Mister: a campanha que espera aprovação (migration 056)

O Regemcast conta ao Regem, só em fatos, que uma campanha espera a aprovação de
uma pessoa (Padrão DMS §15.6); quem escreve a frase, escolhe a hora e avisa o
dono é o Mister, do Regem. **Ninguém aprova por lá**: a aprovação continua só na
tela do Regemcast, com o segundo fator (ver
[`aprovacao-de-disparos.md`](aprovacao-de-disparos.md)), e o e-mail e o aviso no
celular que já saem a quem aprova seguem iguais. Nasce **desligado**
(`AVISOS_AO_MISTER=1` na API) e só vale para a conta conectada pelo clique.

| Item | Como é |
|---|---|
| **Permissão** | Com a chave ligada, o pedido de conexão leva também `mister.propostas.enviar`, opcional. Quem já conectou usa **Conectar de novo pelo Regem** e liga a permissão lá. Sem ela na resposta, a conexão vale do mesmo jeito e nada sai. |
| **Mandar** | `POST {Regem}/api/v1/integracao/mister/propostas`, na volta seguinte ao pedido nascer (até 1 min) e de hora em hora enquanto ele espera: a mesma `chave` (`regemcast/campanha/<id do pedido>`), o mesmo `desde` (a criação do pedido) e `lido_em` novo. O aviso vence com o pedido. O token do DMS ID é à parte, só com essa permissão; a assinatura (§9) usa o segredo da própria ligação. |
| **O que vai** | O nome da campanha (sem link, telefone, e-mail nem aspas, até 60 letras), quantas pessoas recebem, o custo estimado (só quando a moeda é o real), a criação e o prazo do pedido. Nada do texto da mensagem, de quem pediu nem de quem recebe. |
| **Encerrar** | `POST …/propostas/encerrar`: `resolvido` quando a pessoa aprova; `cancelado` quando ela recusa, o prazo acaba ou o pedido é cancelado. |
| **Guardar** | `integracao_regem_mister` (uma linha por conta, RLS): o que está aberto, a espera pedida pelo Regem e a vez da cópia da API. Só a rotina escreve nela; desligar o Regem a apaga. |
| **Respostas** | 401 do token: outro token, uma vez. Ligação inválida ou suspensa e permissão retirada: para até conectar de novo. 404: no dia seguinte. 429 e 503: o `Retry-After`. 400 e 422: o mesmo corpo não vai de novo. Sem resposta: a volta seguinte repete. O teto do Regem é de 20 avisos abertos; o resto espera a vez. |
| **Na tela** | No cartão **Regem**: "Avisos ao Mister: ligados", "desligados (a empresa não deu a permissão)" ou "parados: conecte de novo". |
| **Código** | `avisos-ao-mister.regras.ts` (puro) e `avisos-ao-mister.service.ts` (a cada minuto), em `backend/src/modules/regem/`. Testes: `avisos-ao-mister.regras.spec.ts` e `avisos-ao-mister.pg.spec.ts`. |

### Quem usa o Regem não paga o Regemcast

Decisão do dono (30/09/2026). A conta **ligada** ao Regem é grátis enquanto a
integração estiver ativa — a regra mora num lugar só
(`backend/src/common/gratuidade-regem.ts`) e é calculada na hora, não gravada
na assinatura:

- **Sem teto do plano.** Vale só o limite da própria conta do WhatsApp na Meta
  (o nível do número). `saldoDoPlano` devolve "sem teto".
- **Sem cobrança.** Os disparos não param por falta de pagamento
  (`motivoDeBloqueio`), a conta não vira inadimplente e não recebe os avisos de
  fim do grátis (`CobrancaJob`).
- **Ao ligar**, as campanhas que estavam paradas por falta de saldo ou de
  pagamento voltam à fila.
- **Nas telas** (site e app): o Plano e o Painel dizem "Grátis pelo Regem" e
  escondem a lista de planos; quem ainda tem assinatura paga é avisado de que
  pode cancelar a renovação — nada é cancelado sozinho no Mercado Pago. Quem
  NÃO usa o Regem vê o informativo: 30 dias grátis para toda conta nova, e quem
  usa o Regem não paga, é só ativar a integração.
- **Ao desligar** a integração (o dono ou a distribuição), a gratuidade acaba:
  quem tem plano pago ou ainda está no grátis de entrada segue como está; os
  demais ganham a **carência** (`CARENCIA_DIAS`, 5) — o grátis termina naquele
  instante, sai o aviso por e-mail com a frase própria, e os disparos param
  depois da carência se a conta não tiver plano. O teto do plano volta junto.
- Só cliente de verdade do Regem liga uma conta — a distribuição, pelo
  console, ou o presidente de uma empresa do Regem, autorizando no próprio
  Regem (o "Conectar pelo Regem") —, então só ele recebe a gratuidade. O console mostra quantas contas estão "grátis pelo
  Regem" e tira essas contas das contagens de "em grátis" e "inadimplentes".

### Clientes

O dono declara o consentimento e começa (`POST /integracoes/regem/importar`).
Uma leitura completa = um registro em `importacao` (formato `regem`) e a lista
**"Clientes Regem"**. Os clientes vêm pelo cursor, 500 por página:

| Cliente do Regem | O que acontece aqui |
| --- | --- |
| Pode receber | Entra como contato (`consentimento_origem = 'api'`) e na lista. Com o aceite que o próprio cliente deu no Regem, a evidência é o aceite (data, origem e o texto mostrado); sem ele, a declaração do dono. Quem já está na base mantém o cadastro e o consentimento que tinha. |
| Pediu para sair no Regem, ou recusou o aceite | Entra (ou passa a estar) **descadastrado**, origem `regem`. Descadastro nunca é desfeito. |
| Só comprou em marketplace | Fica de fora. |
| Só comprou pela 99 | Só entra com a autorização do dono. |
| Telefone que não serve (0800, vazio, fora do padrão) | Fica de fora (`clientes_invalidos`). |
| **Esquecido** no Regem (a lápide, `removido`) | O contato é **anonimizado**, como o pedido de exclusão da tela do contato (`contato/anonimizar.ts`): dados pessoais e compras somem, o número fica bloqueado. Se o mesmo contato ainda está ligado a outro cliente vivo do Regem (cadastro duplicado que a loja apagou lá), só a ligação sai. |

Cada cliente fica ligado ao contato em `integracao_regem_cliente` — é por ela
que a lápide acha quem anonimizar e que desfazer a 99 acha quem entrou só por
ela.

### Vendas

Começam quando a leitura dos clientes termina, do começo do cursor (a carga do
Regem para o RegemCast cobre **3 anos**). Venda **confirmada** vira compra
(`compra.fonte = 'regem'`): o faturamento do Regem (`receita_centavos`, a
definição única do Painel), a data de faturamento, o tipo (entrega / retirada /
salão — balcão e mesa contam como salão), o canal, o bairro (a distância
"~3.2 km" que a loja por quilômetro guarda no lugar dele não conta) e os itens
resumidos. Venda **cancelada ou removida** desfaz a compra. Ficam de fora (e
contam em `pedidos_ignorados`): não confirmada, marketplace (a 99 só
autorizada), sem cliente ou sem telefone, a compra de quem **pediu para sair**
aqui, e — quando a loja também liga o **Cardápio Web direto** aqui — a venda do
canal `cardapio_web`, para a mesma venda não contar duas vezes.

O contato da compra é achado pelo telefone, nas duas formas do celular. Venda
de um cliente que a leitura de clientes ainda não trouxe (ele entrou no Regem
depois dela) faz os clientes serem lidos de novo **antes** de gravar a página,
uma vez por passo — senão a primeira compra dele se perderia. Os totais do
contato são refeitos de TODAS as compras, de qualquer fonte.

### 99Food — a autorização é do dono, registrada aqui

O Regem tem o número real do cliente da 99, mas o cliente não deu aceite de
marketing à loja. Por isso a 99 só entra quando o dono **autoriza no RegemCast**
(`POST /integracoes/regem/99`), aceitando o texto que o servidor devolve em
`textoAutorizacao99` — gravado com quem e quando (`autorizacao_99_*`) — sob a
responsabilidade da empresa (CNPJ). O Regem só entrega a 99 quando o token tem
o escopo `vendas.99food.ler`: a distribuição emite outro token e o liga. Quando
as duas coisas se encontram (autorização + escopo), tudo é relido do começo,
porque os clientes e as vendas da 99 tinham ficado para trás no cursor.

**Desfazer** a autorização tira na hora as compras da 99 e os contatos que
entraram **só** por ela (nascidos de uma leitura do Regem, sem compra de outra
fonte e sem descadastro — o descadastro fica, para o número não voltar).

### Estados

| Estado | Clientes | Vendas |
| --- | --- | --- |
| `parado` | Sem a declaração do dono (ou outra empresa). | Esperando os clientes terminarem. |
| `carga` | A leitura completa, do começo do cursor. | Idem, até 3 anos. |
| `em_dia` | A cada 30 min, o que mudou desde a última leitura. **Atualizar agora** (`POST /integracoes/regem/atualizar`) antecipa. | Idem. |
| `falhou` | O Regem recusou (token, escopo). O motivo aparece na tela; ligar de novo ou **Atualizar agora** retoma de onde parou. | Idem. |

### Ritmo, concorrência e erros

- O job (`RegemJob`, a cada 20 s) reserva até 8 contas por volta com a trava no
  banco (`trava_ate`, 5 min) e uma **CTE materializada**. Um passo lê até 5
  páginas de clientes e 5 de vendas, com 1,2 s entre elas — abaixo das 60
  consultas por minuto que o Regem aceita por token. Nenhuma chamada ao Regem
  acontece com transação aberta.
- Cada página é gravada com a linha da integração travada (`for update`) e só
  se o cursor ainda for o que foi lido: recomeçar, autorizar a 99, trocar de
  empresa ou desligar no meio de um passo faz o passo parar, nunca gravar por
  cima.

| Erro | O que acontece |
| --- | --- |
| 429 | Espera o `Retry-After` (60 s se não vier, no máximo 10 min) e continua do mesmo ponto. |
| 5xx, rede, tempo esgotado (20 s) | Espera 2 min e continua. |
| 401 | Token revogado ou trocado: as duas fases param (`falhou`); a distribuição liga de novo. |
| 403 e demais 4xx | A fase para (`falhou`), com o motivo do Regem (`detail` do problem+json) na tela. |
| Erro nosso (banco, código) | Motivo genérico na tela, detalhe no log; tenta de novo em 5 min. |

## DMS Graph

O DMS Graph é o produto da DMS que trata imagem e vídeo. **Não é a Graph API da Meta**: por isso o código usa o nome
`dms-graph` e as tabelas `dms_graph_*` (migration 052). Nasce desligado (`DMS_GRAPH_LIGADO`, ver [`deploy.md`](deploy.md)).

- **Quem conecta:** o dono da conta, em Configuração → Integrações. A conta precisa de CNPJ, porque a conta da empresa no
  Graph nasce por ele. O responsável entra com o DMS ID na página do Graph e autoriza. A volta é
  `APP_URL` + `/integracoes/graph/volta`.
- **O que o Regemcast pede:** só `videos.ajustar`, que não usa IA nem franquia. Editar e criar imagem ficam para quando o
  editor tiver a tela delas.
- **Onde se usa:** no editor do modelo, no cabeçalho com vídeo enviado do computador: trecho, proporção e texto curto. O
  resultado sai em MP4 720p e vira uma **mídia nova**. A original não muda, e o modelo só passa a usar a nova ao salvar.
- **Limites:** o ajuste aceita até 12 MB e 3 minutos, e devolve até 16 MB. O vídeo de 12 a 16 MB segue valendo no modelo, só
  não passa pelo ajuste. A empresa ajusta um vídeo por vez.
- **Idempotência:** a mesma mídia com o mesmo pedido cai no mesmo ajuste e gera uma mídia só. Se o resultado vencer no
  Graph (24 horas), a próxima tentativa nasce numa linha nova, com outra chave.
