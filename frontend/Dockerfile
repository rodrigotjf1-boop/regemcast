# RegemCast — Web (Next.js, output standalone).
#
# O contexto de build é a RAIZ do repositório:
#   docker build -f frontend/Dockerfile -t regemcast-web .
#
# Segredo NÃO entra aqui — e, desde a config em runtime, NADA de configuração
# entra: o endereço da API é lido pelo servidor Next a cada inicialização, da
# variável API_URL_PUBLICA (ver src/lib/config-runtime.tsx). A imagem é a mesma
# em qualquer ambiente; trocar de domínio é trocar a variável e reiniciar.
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
# O .npmrc vai junto com o package.json, antes do npm ci: a imagem instala com a mesma política de peças do CI (script
# de instalação só o revisado no "allowScripts" do package.json; nada de git nem de endereço solto) — AG0, A45.
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci

# ---------------------------------------------------------------- build
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY frontend/ ./
# Garante que public/ exista: COPY de pasta ausente quebra o estágio final, e
# um projeto sem arquivo estático nenhum é perfeitamente válido.
RUN mkdir -p public && npm run build

# ---------------------------------------------------------------- runtime
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3001
# Sem HOSTNAME=0.0.0.0 o servidor standalone escuta só em localhost e o
# container responde "conexão recusada" de fora, sem log nenhum.
ENV HOSTNAME=0.0.0.0
WORKDIR /app

# O standalone já traz o mínimo de node_modules de que precisa — não se copia
# a pasta inteira de dependências para cá.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public

# O npm que vem na base só serve para montar: na imagem que vai para o ar ele é peça a mais, sem uso.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
USER node
EXPOSE 3001

# Redirecionar (307 para a tela de login) é resposta saudável; só 5xx e conexão
# recusada contam como falha.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/',{redirect:'manual'}).then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
