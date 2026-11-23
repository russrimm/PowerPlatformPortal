FROM node:24.14.0-bookworm-slim
WORKDIR /opt/builder
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force
COPY build.ts ./
RUN ./node_modules/.bin/esbuild build.ts --platform=node --format=esm --packages=external --outfile=build.mjs
USER node
ENTRYPOINT ["node", "/opt/builder/build.mjs"]
