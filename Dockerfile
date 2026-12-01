FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV PORT=8080
ENV WORKSPACE_ROOT=/workspaces

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    coreutils \
    curl \
    findutils \
    git \
    grep \
    gzip \
    make \
    python3 \
    python3-pip \
    util-linux \
    wget \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY server.js ./

RUN mkdir -p /workspaces && chmod 700 /workspaces

EXPOSE 8080
CMD ["npm", "start"]
