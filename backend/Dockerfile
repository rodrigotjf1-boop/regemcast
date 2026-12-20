# RegemCast — API.
#
# O contexto de build é a RAIZ do repositório, não a pasta backend/:
#   docker build -f backend/Dockerfile -t regemcast-api .
# Assim a imagem carrega também database/migrations, e `npm run migrate` roda
# de dentro do container — o mesmo binário que sobe é o que aplica o schema.
#
# Nada de ARG com segredo: build arg fica gravado no histórico da imagem e
# `docker history` mostra para qualquer um que baixe. Segredo entra só em
# runtime, por variável de ambiente.
#
# Node na versão EXATA, igual nos três estágios: 24.24.0, a versão de
# segurança do Node de 07/12/2026 na linha 24 (antes, a 22.23.4, de
# 21/10/2026). Tag flutuante (`24-alpine`) deixa o construtor do deploy
# reaproveitar a camada antiga em cache. A mesma versão está no CI
# (`NODE_VERSAO` em .github/workflows/ci.yml), que roda `node -v` dentro desta
# imagem e falha se as duas divergirem.

# ---------------------------------------------------------------- deps
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS deps
WORKDIR /app
# argon2 é módulo nativo: sem toolchain o node-gyp falha no musl. Estes pacotes
# ficam só aqui e não vão para a imagem final.
RUN apk add --no-cache python3 make g++
# O .npmrc vai junto com o package.json, antes do npm ci: a imagem instala com a mesma política de peças do CI (script
# de instalação só o revisado no "allowScripts" do package.json — o do argon2, preso à versão; nada de git nem de
# endereço solto) — AG0, A45.
COPY backend/package.json backend/package-lock.json backend/.npmrc ./
RUN npm ci

# ---------------------------------------------------------------- build
FROM deps AS build
WORKDIR /app
COPY backend/tsconfig.json backend/nest-cli.json ./
COPY backend/src ./src
RUN npm run build

# ---------------------------------------------------------------- deps de produção
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS prod-deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY backend/package.json backend/package-lock.json backend/.npmrc ./
RUN npm ci --omit=dev && npm cache clean --force

# ---------------------------------------------------------------- runtime
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
# A versão no ar (o commit): o EasyPanel passa GIT_SHA como argumento de build
# (não é segredo); APP_VERSAO explícito vence. É a versão da batida e dos erros
# que vão ao hub da DMS (modules/hub) e a de /saude/pronto/detalhe. Vazia, vale
# a do package.json.
ARG GIT_SHA=
ARG APP_VERSAO=${GIT_SHA}
ENV NODE_ENV=production
ENV PORT=3000
ENV APP_VERSAO=${APP_VERSAO}
WORKDIR /app

# O usuário `node` (uid 1000) já vem na imagem. Rodar como root em container é
# convite para escalada de privilégio se algum dia houver RCE na aplicação.
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build     --chown=node:node /app/dist ./dist
COPY --chown=node:node backend/package.json ./package.json
COPY --chown=node:node backend/scripts ./scripts
COPY --chown=node:node database/migrations ./database/migrations
# CA raiz do Supabase — sem ela a conexão TLS falha com SELF_SIGNED_CERT_IN_CHAIN.
COPY --chown=node:node backend/certs ./certs

# O npm que vem na base só serve para montar: na imagem que vai para o ar ele é peça a mais, sem uso.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
USER node
EXPOSE 3000

# fetch é global no Node 22 — não precisa de curl nem wget na imagem.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
