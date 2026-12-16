using System.Net;
using Microsoft.Extensions.FileProviders;

if (args.Length is not (2 or 3))
{
    Console.Error.WriteLine("Usage: LocalCS2 <game/csgo> <awpy.gg dist> [port]");
    return 1;
}
var port = args.Length == 3 ? int.Parse(args[2]) : 4184;
var dist = Path.GetFullPath(args[1]);
if (!File.Exists(Path.Combine(args[0], "pak01_dir.vpk")) ||
    !File.Exists(Path.Combine(args[0], "maps", "de_dust2.vpk")))
{
    Console.Error.WriteLine("Dust II packages missing. Set CS2_DIR to the installed game/csgo directory.");
    return 1;
}
var scene = new DustScene(args[0]);
var builder = WebApplication.CreateSlimBuilder();
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, port));
var app = builder.Build();
app.Use(async (context, next) =>
{
    var request = context.Request;
    if (request.Host.Host is not ("127.0.0.1" or "localhost") ||
        (request.Headers.TryGetValue("Origin", out var origin) && origin != "http://" + request.Host) ||
        request.Headers["Sec-Fetch-Site"] == "cross-site" && request.Path.StartsWithSegments("/__cs2"))
    {
        context.Response.StatusCode = 403;
        return;
    }
    context.Response.Headers["Cross-Origin-Resource-Policy"] = "same-origin";
    context.Response.Headers.CacheControl = "no-store";
    await next();
});
app.MapGet("/__cs2/scene", () => Results.Json(scene.Manifest));
app.MapGet("/__cs2/blocks/{id:int}", (int id) => id >= 0 && id < scene.BlockCount
    ? Results.Bytes(scene.Block(id)) : Results.NotFound());

// Load the two player rigs only on demand. A game update that changes
// the models must not prevent the map viewer from starting.
var players = new Lazy<ReplayModels?>(() =>
{
    try { return new ReplayModels(args[0]); }
    catch (Exception error)
    {
        app.Logger.LogWarning(error, "Local CS2 players unavailable");
        return null;
    }
});
app.MapGet("/__cs2/players/scene", () => players.Value is { } models
    ? Results.Json(models.Manifest) : Results.StatusCode(503));
app.MapGet("/__cs2/players/blocks/{id:int}", (int id) => players.Value is { } models &&
    id >= 0 && id < models.BlockCount ? Results.Bytes(models.Block(id)) : Results.NotFound());

// Only this local server opts the viewer in. The normal static site never
// queries localhost and the game directory is never a static file root.
foreach (var path in new[] { "/", "/tools/map-viewer/" })
{
    var html = File.ReadAllText(Path.Combine(dist, path.Trim('/'), "index.html"))
        .Replace("</head>", "<meta name=\"awpy-local-cs2\" content=\"de_dust2\" /></head>");
    app.MapGet(path, () => Results.Content(html, "text/html"));
    app.MapGet(path + "index.html", () => Results.Content(html, "text/html"));
}
var provider = new PhysicalFileProvider(dist);
app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = provider });
app.UseStaticFiles(new StaticFileOptions { FileProvider = provider });
app.Lifetime.ApplicationStarted.Register(() =>
    Console.WriteLine($"Open http://127.0.0.1:{port}/tools/map-viewer/?map=de_dust2#b-site"));
await app.RunAsync();
return 0;
