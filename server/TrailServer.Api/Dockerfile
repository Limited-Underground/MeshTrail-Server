FROM mcr.microsoft.com/dotnet/sdk:10.0-noble AS build
WORKDIR /src
COPY server/TrailServer.Api/TrailServer.Api.csproj server/TrailServer.Api/
RUN dotnet restore server/TrailServer.Api/TrailServer.Api.csproj
COPY server/TrailServer.Api/ server/TrailServer.Api/
RUN dotnet publish server/TrailServer.Api/TrailServer.Api.csproj --configuration Release --no-restore --output /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble AS runtime
WORKDIR /app
COPY --from=build /app/publish .
USER $APP_UID
EXPOSE 8080 8443
ENTRYPOINT ["dotnet", "TrailServer.Api.dll"]
