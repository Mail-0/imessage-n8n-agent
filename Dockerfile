FROM node:24-alpine AS channels
RUN npm install --prefix /keiki --omit=dev --no-audit --no-fund --ignore-scripts @onkeiki/channels@0.1.7

FROM n8nio/n8n:2.50.6
COPY --from=channels /keiki/node_modules /opt/keiki/node_modules
COPY keiki-workflow.cjs /opt/keiki/node_modules/keiki-workflow.cjs
ENV NODE_PATH=/opt/keiki/node_modules
