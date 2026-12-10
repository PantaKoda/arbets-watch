using System.Security.Cryptography;
using System.Text;

namespace ArbetsWatch.Web.Hosting;

/// <summary>
/// Bearer tokens for the worker API. Each configured token is kept only as its SHA-256 digest, and a presented token is
/// compared against every scope's digest with <see cref="CryptographicOperations.FixedTimeEquals"/>, so neither the
/// position of a wrong character nor which scope matched shows in the timing.
/// </summary>
public sealed class WorkerAuth
{
    private readonly (WorkerScope Scope, byte[] Digest)[] _tokens;

    public WorkerAuth(IReadOnlyDictionary<WorkerScope, string> tokens)
    {
        _tokens = [.. tokens.Select(t => (t.Key, SHA256.HashData(Encoding.UTF8.GetBytes(t.Value))))];
    }

    public bool HasAny => _tokens.Length > 0;

    /// <summary>The scope the request's bearer token grants, or null for a missing, malformed or unknown token.</summary>
    public WorkerScope? Authenticate(HttpRequest request)
    {
        var header = request.Headers.Authorization.ToString();
        const string prefix = "Bearer ";
        if (request.Headers.Authorization.Count != 1 || !header.StartsWith(prefix, StringComparison.Ordinal) || header.Length > prefix.Length + 512)
        {
            return null;
        }

        var presented = SHA256.HashData(Encoding.UTF8.GetBytes(header[prefix.Length..]));
        WorkerScope? found = null;
        foreach (var (scope, digest) in _tokens)
        {
            // No early exit: every digest is compared whatever the outcome.
            if (CryptographicOperations.FixedTimeEquals(presented, digest))
            {
                found = scope;
            }
        }

        return found;
    }
}
