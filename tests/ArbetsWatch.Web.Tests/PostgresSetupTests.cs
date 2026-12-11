using ArbetsWatch.Web.Pipeline;
using Npgsql;

namespace ArbetsWatch.Web.Tests;

public sealed class PostgresSetupTests
{
    [Fact]
    public async Task The_documented_setup_gives_the_server_a_role_that_owns_its_schema_and_nothing_more()
    {
        var admin = TestDatabase.Admin();
        var suffix = Guid.NewGuid().ToString("N");
        var (role, schema, password) = ("t_role_" + suffix, "t_" + suffix, "pw-" + suffix);
        var script = (await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "postgres-setup.sql")))
            .Replace("arbetswatch_app", role, StringComparison.Ordinal)
            .Replace("arbetswatch", schema, StringComparison.Ordinal)
            .Replace("replace-with-a-long-random-password", password, StringComparison.Ordinal);

        await ExecuteAsync(admin, script);
        try
        {
            var asRole = new NpgsqlConnectionStringBuilder(admin) { Username = role, Password = password }.ConnectionString;
            using (var store = PipelineStore.Open(asRole, schema))
            {
                Assert.NotNull(await store.SaveProfileAsync("""{"schema":1}""", 0, null, DateTimeOffset.UtcNow));
                Assert.Equal(1, (await store.GetProfileAsync())!.Version);
            }

            await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(asRole, "CREATE SCHEMA t_not_allowed_" + suffix));
            await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(asRole, $"CREATE ROLE t_not_allowed_{suffix}"));
        }
        finally
        {
            await ExecuteAsync(admin, $"DROP SCHEMA IF EXISTS {schema} CASCADE; DROP ROLE IF EXISTS {role};");
        }
    }

    [Fact]
    public async Task Two_servers_starting_at_once_migrate_the_schema_once()
    {
        using var db = new TestDatabase();
        var opened = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(db.Open)));
        foreach (var store in opened)
        {
            store.Dispose();
        }

        await using var connection = new NpgsqlConnection(db.AdminConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"SELECT COUNT(*), MAX(version) FROM {db.Schema}.schema_migration", connection);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        Assert.Equal((long)PipelineStore.SchemaVersion, reader.GetInt64(0));
        Assert.Equal(PipelineStore.SchemaVersion, reader.GetInt32(1));
    }

    [Fact]
    public void A_missing_schema_is_reported_and_never_created()
    {
        var admin = TestDatabase.Admin();
        var schema = "t_missing_" + Guid.NewGuid().ToString("N");

        var thrown = Assert.Throws<InvalidOperationException>(() => PipelineStore.Open(admin, schema));
        Assert.Contains("doesn't exist", thrown.Message, StringComparison.Ordinal);
        Assert.Throws<ArgumentException>(() => PipelineStore.Open(admin, "Bad-Name"));
    }

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
