# ArbetsWatch web server for a private host (docs/pipeline.md, "Running behind Tailscale").
#
# Build:  docker build -t arbetswatch-web .
# Run:    docker run -d --name arbetswatch -v arbetswatch-data:/data -p 127.0.0.1:5317:5317 \
#           -e ARBETSWATCH_WEB_MODE=private -e ARBETSWATCH_WEB_HOSTS=arbetswatch.<tailnet>.ts.net \
#           -e ARBETSWATCH_PG='Host=...;Port=5432;Database=postgres;Username=arbetswatch;Password=...' \
#           -e ARBETSWATCH_TOKEN_TRIAGE=... -e ARBETSWATCH_TOKEN_DOCUMENTS=... -e ARBETSWATCH_TOKEN_BACKUP=... \
#           arbetswatch-web
#
# The image holds no secret: the Postgres connection string, tokens and the optional DeepL key come from the
# environment at run time. The pipeline's state is in Postgres (back it up through the export); /data holds only the
# ad cache, which downloads again.

# ---- Phone interface ----------------------------------------------------------------------------------------
# Vite writes it to src/ArbetsWatch.Web/wwwroot/app (ui/vite.config.ts); the build stage below copies it in.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS ui
WORKDIR /src/ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY ui/ ./
RUN npm run check && npm run build

# ---- Build ------------------------------------------------------------------------------------------------
# The SDK band must match global.json (10.0.4xx, latest patch).
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# Restore first, from the project files and lock files only, so source edits don't invalidate the package layer.
COPY global.json Directory.Build.props Directory.Packages.props ./
COPY src/ArbetsWatch.Core/ArbetsWatch.Core.csproj src/ArbetsWatch.Core/packages.lock.json src/ArbetsWatch.Core/
COPY src/ArbetsWatch.Web/ArbetsWatch.Web.csproj src/ArbetsWatch.Web/packages.lock.json src/ArbetsWatch.Web/
RUN dotnet restore src/ArbetsWatch.Web/ArbetsWatch.Web.csproj --locked-mode

COPY src/ArbetsWatch.Core/ src/ArbetsWatch.Core/
COPY src/ArbetsWatch.Web/ src/ArbetsWatch.Web/
COPY --from=ui /src/src/ArbetsWatch.Web/wwwroot/app/ src/ArbetsWatch.Web/wwwroot/app/
# Framework-dependent and portable (no runtime identifier): the lock files stay as the Windows release needs them,
# and SQLite's native library for linux-x64 or linux-arm64 is picked at run time.
RUN dotnet publish src/ArbetsWatch.Web/ArbetsWatch.Web.csproj --configuration Release --no-restore --output /app \
    -p:UseAppHost=false

# ---- Run --------------------------------------------------------------------------------------------------
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app
COPY --from=build /app ./

ENV ARBETSWATCH_DATA_DIR=/data \
    ARBETSWATCH_WEB_MODE=private \
    ARBETSWATCH_WEB_LISTEN=0.0.0.0 \
    ARBETSWATCH_WEB_PORT=5317 \
    DOTNET_gcServer=0

# The image's unprivileged user (APP_UID, 1654) owns the data folder; nothing runs as root.
RUN mkdir -p /data && chown "$APP_UID" /data
VOLUME /data
USER $APP_UID
EXPOSE 5317

# The aspnet image has no curl; the server checks itself. Exit 75 asks the orchestrator for a restart (cache reset).
HEALTHCHECK --interval=30s --timeout=6s --start-period=30s --retries=3 CMD ["dotnet", "ArbetsWatch.Web.dll", "healthcheck"]
ENTRYPOINT ["dotnet", "ArbetsWatch.Web.dll"]
