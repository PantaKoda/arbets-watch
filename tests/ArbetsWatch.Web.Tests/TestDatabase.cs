using ArbetsWatch.Web.Pipeline;
using Npgsql;

namespace ArbetsWatch.Web.Tests;

/// <summary>
/// A schema of its own in a real Postgres for one test, dropped afterwards. The server is given an admin connection in
/// <c>ARBETSWATCH_TEST_PG</c> (a local container, or the CI service). Without it the pipeline tests are reported as
/// skipped, never as passed; with <c>ARBETSWATCH_TEST_PG_REQUIRED=1</c> (set in CI) a missing database fails them instead.
/// </summary>
internal sealed class TestDatabase : IDisposable
{
    public const string Variable = "ARBETSWATCH_TEST_PG";
    public const string RequiredVariable = "ARBETSWATCH_TEST_PG_REQUIRED";

    public TestDatabase()
    {
        AdminConnectionString = Admin();
        Schema = "t_" + Guid.NewGuid().ToString("N");
        Execute($"CREATE SCHEMA {Schema}");
    }

    public string AdminConnectionString { get; }

    public string Schema { get; }

    /// <summary>The admin connection string, or the test skipped (or failed, where Postgres is required).</summary>
    public static string Admin()
    {
        if (Environment.GetEnvironmentVariable(Variable) is { Length: > 0 } connection)
        {
            return connection;
        }

        if (Environment.GetEnvironmentVariable(RequiredVariable) == "1")
        {
            throw new InvalidOperationException($"{RequiredVariable}=1 but {Variable} is not set: these tests need a Postgres database.");
        }

        Assert.Skip($"Needs a Postgres database: set {Variable} to an admin connection string (docs/pipeline.md, \"Tests\").");
        return string.Empty;
    }

    public PipelineStore Open() => PipelineStore.Open(AdminConnectionString, Schema);

    /// <summary>Another empty schema in the same database, e.g. to restore into. Dropped with this one.</summary>
    public string NewSchema()
    {
        var name = "t_" + Guid.NewGuid().ToString("N");
        Execute($"CREATE SCHEMA {name}");
        _extra.Add(name);
        return name;
    }

    private readonly List<string> _extra = [];

    public void Execute(string sql)
    {
        using var connection = new NpgsqlConnection(AdminConnectionString);
        connection.Open();
        using var command = new NpgsqlCommand(sql, connection);
        command.ExecuteNonQuery();
    }

    public void Dispose()
    {
        foreach (var schema in _extra.Prepend(Schema))
        {
            try
            {
                Execute($"DROP SCHEMA IF EXISTS {schema} CASCADE");
            }
            catch (NpgsqlException)
            {
                // Best effort: a schema left behind holds only test rows.
            }
        }
    }
}
