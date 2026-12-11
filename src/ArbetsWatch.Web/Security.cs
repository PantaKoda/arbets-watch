using System.Text.RegularExpressions;
using ArbetsWatch.Web.Hosting;
using Microsoft.AspNetCore.Http.Features;

namespace ArbetsWatch.Web;

/// <summary>
/// Sets the browser protections on every response that has a body, errors included (a refused Host name has none). The policy allows only this origin's own
/// scripts and styles, so ad text that somehow reached the page as markup still could not run, and Trusted Types
/// makes the markup-writing DOM calls fail outright (the frontend builds everything with text nodes).
/// </summary>
internal sealed class SecurityHeadersMiddleware(RequestDelegate next)
{
    internal const string ContentSecurityPolicy =
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

    /// <summary>
    /// The pipeline app under /app is built with Solid, which clones its compiled JSX templates from HTML strings. So
    /// there, and only there, one Trusted Types policy named "solid" may exist (created once by the app itself, before
    /// its first render, refusing markup that could run script); everything else is the same policy as above.
    /// </summary>
    internal const string AppContentSecurityPolicy =
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types solid";

    internal static bool IsApp(HttpRequest request) => request.Path.StartsWithSegments("/app", StringComparison.OrdinalIgnoreCase);

    public Task InvokeAsync(HttpContext context)
    {
        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers.ContentSecurityPolicy = IsApp(context.Request) ? AppContentSecurityPolicy : ContentSecurityPolicy;
            headers.XContentTypeOptions = "nosniff";
            headers.XFrameOptions = "DENY";
            headers["Referrer-Policy"] = "no-referrer";
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            headers["Cross-Origin-Resource-Policy"] = "same-origin";
            headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";
            headers["X-Robots-Tag"] = "noindex";
            headers.CacheControl = RequestGuardMiddleware.IsApi(context.Request) || RequestGuardMiddleware.IsDownload(context.Request)
                ? "no-store"
                : "no-cache";
            return Task.CompletedTask;
        });

        return next(context);
    }
}

/// <summary>
/// Reading is allowed everywhere; anything else only on the routes listed in <see cref="WriteRoutes"/>, and only when the
/// pipeline is on. In the default loopback mode without the pipeline that list is empty, so the server stays read-only.
/// <para>
/// API calls started by another site are refused: they could not read the answer, but could still spend DeepL quota,
/// upstream requests or, with the pipeline, change state. The required header decides that for the browser API. A page on
/// another origin can only send it after a CORS preflight, and the preflight is refused here, so this holds in a browser
/// that doesn't send Sec-Fetch-Site too. Writes must also be JSON, which a cross-origin form can't send without a
/// preflight either.
/// </para>
/// <para>
/// The worker API (<c>/api/worker/*</c>) is for scripts, not pages: it needs a bearer token instead of the header
/// (checked by <see cref="WorkerApi"/>), and a browser request from any other site is still refused.
/// </para>
/// </summary>
internal sealed class RequestGuardMiddleware(RequestDelegate next, HostingOptions hosting)
{
    internal const string RequiredHeader = "X-ArbetsWatch";
    internal const long SmallBody = 8 * 1024;
    internal const long LargeBody = 64 * 1024;

    /// <summary>Every state-changing route there is, with its body limit. Paths are matched case-insensitively, as routing does.</summary>
    internal static readonly (Regex Path, long MaxBody)[] WriteRoutes =
    [
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/action"), SmallBody),
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/fetch"), SmallBody),
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/translate"), SmallBody),
        (Route("/api/pipeline/translation"), SmallBody),
        (Route("/api/pipeline/prepare"), SmallBody),
        (Route("/api/pipeline/profile"), LargeBody),
        (Route("/api/pipeline/profile/preview"), LargeBody),
        (Route("/api/pipeline/profile/rerun"), SmallBody),
        (Route("/api/pipeline/storage/clear"), SmallBody),
        (Route("/api/pipeline/storage/retention"), SmallBody),
        (Route("/api/pipeline/storage/reset-cache"), SmallBody),
        (Route("/api/pipeline/storage/clear-logs"), SmallBody),
        (Route("/api/pipeline/export-ticket"), SmallBody),
        (Route("/api/pipeline/settings"), SmallBody),
        (Route("/api/pipeline/preferences"), LargeBody),
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/events"), SmallBody),
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/events/[0-9]{1,18}/edit"), SmallBody),
        (Route("/api/pipeline/candidates/[0-9A-Za-z_-]{1,40}/events/[0-9]{1,18}/remove"), SmallBody),
        (Route("/api/worker/triage/claim"), SmallBody),
        (Route("/api/worker/triage/ratings"), LargeBody),
        (Route("/api/worker/documents/claim"), SmallBody),
        (Route("/api/worker/documents/status"), SmallBody),
    ];

    /// <summary>Case-insensitive, because routing is: "/API/ads" reaches the same endpoint as "/api/ads".</summary>
    internal static bool IsApi(HttpRequest request) => request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase);

    internal static bool IsWorker(HttpRequest request) => request.Path.StartsWithSegments("/api/worker", StringComparison.OrdinalIgnoreCase);

    /// <summary>One-time export download links (<see cref="PipelineApi"/>): opened by navigation, so they can't carry the header.</summary>
    internal static bool IsDownload(HttpRequest request) => request.Path.StartsWithSegments("/export", StringComparison.OrdinalIgnoreCase);

    public Task InvokeAsync(HttpContext context)
    {
        var request = context.Request;
        var reading = HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);
        long? bodyLimit = null;

        // A refused write's body is never read: the connection closes, so a client reusing it doesn't find it cut short.
        Task Refuse(int status)
        {
            context.Response.StatusCode = status;
            if (!reading)
            {
                context.Response.Headers.Connection = "close";
            }

            return Task.CompletedTask;
        }

        if (!reading)
        {
            if (!hosting.PipelineEnabled || !HttpMethods.IsPost(request.Method) || WriteLimit(request.Path.Value) is not { } limit)
            {
                context.Response.Headers.Allow = "GET, HEAD";
                return Refuse(StatusCodes.Status405MethodNotAllowed);
            }

            bodyLimit = limit;
        }

        var site = request.Headers["Sec-Fetch-Site"].ToString();
        var otherSite = site is "cross-site" or "same-site";
        if (IsWorker(request) || IsDownload(request))
        {
            if (otherSite)
            {
                return Refuse(StatusCodes.Status403Forbidden);
            }
        }
        else if (IsApi(request) && (request.Headers[RequiredHeader] != "1" || otherSite))
        {
            return Refuse(StatusCodes.Status403Forbidden);
        }

        if (bodyLimit is { } max)
        {
            if (!IsJson(request.ContentType))
            {
                return Refuse(StatusCodes.Status415UnsupportedMediaType);
            }

            if (request.ContentLength is > 0 && request.ContentLength > max)
            {
                return Refuse(StatusCodes.Status413PayloadTooLarge);
            }

            // Kestrel's limit is 0 for everything else; this route may read up to its own limit, chunked or not.
            if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
            {
                size.MaxRequestBodySize = max;
            }
        }

        return next(context);
    }

    internal static long? WriteLimit(string? path)
    {
        if (path is null)
        {
            return null;
        }

        foreach (var (pattern, max) in WriteRoutes)
        {
            if (pattern.IsMatch(path))
            {
                return max;
            }
        }

        return null;
    }

    private static bool IsJson(string? contentType) =>
        contentType is not null &&
        Microsoft.Net.Http.Headers.MediaTypeHeaderValue.TryParse(contentType, out var media) &&
        string.Equals(media.MediaType.Value, "application/json", StringComparison.OrdinalIgnoreCase) &&
        (media.Charset.Value is null || string.Equals(media.Charset.Value, "utf-8", StringComparison.OrdinalIgnoreCase));

    private static Regex Route(string path) =>
        new($"^{path}/?\\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
}
