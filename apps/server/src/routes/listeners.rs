use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::listener::{Listener, ListenerInput, ListenerRow};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/{id}", get(get_one).put(update).delete(remove))
}

fn validate_port(port: i64) -> AppResult<()> {
    if !(1..=65535).contains(&port) {
        return Err(AppError::Validation("port_out_of_range".to_string()));
    }
    Ok(())
}

async fn bind_port_collision(
    pool: &sqlx::SqlitePool,
    bind: &str,
    port: i64,
    exclude_id: Option<&str>,
) -> AppResult<bool> {
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM listeners WHERE bind = ? AND port = ? AND id != ? LIMIT 1",
    )
    .bind(bind)
    .bind(port)
    .bind(exclude_id.unwrap_or(""))
    .fetch_optional(pool)
    .await?;
    Ok(existing.is_some())
}

/// `status` (written by the supervisor when it binds/stops a listener) and
/// `connections` (the engine's live open-connection count) are observed
/// runtime state. They're never taken from a client, and the stored
/// `connections` column is ignored in favour of the live count.
fn into_live(state: &AppState, row: ListenerRow) -> Listener {
    let mut listener = row.into_model();
    listener.connections = state.engine.active_connection_counts().get(&listener.id).copied().unwrap_or(0);
    listener
}

async fn fetch_listener(state: &AppState, id: &str) -> AppResult<Listener> {
    let row = sqlx::query_as::<_, ListenerRow>(
        "SELECT id, name, protocol, bind, port, enabled, default_action, auth_enabled, auth_username, auth_password, status, connections
         FROM listeners WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("not_found".to_string()))?;
    Ok(into_live(state, row))
}

async fn list(State(state): State<AppState>) -> AppResult<Json<Vec<Listener>>> {
    let rows = sqlx::query_as::<_, ListenerRow>(
        "SELECT id, name, protocol, bind, port, enabled, default_action, auth_enabled, auth_username, auth_password, status, connections
         FROM listeners ORDER BY rowid",
    )
    .fetch_all(&state.pool)
    .await?;
    let counts = state.engine.active_connection_counts();
    let listeners = rows
        .into_iter()
        .map(|row| {
            let mut listener = row.into_model();
            listener.connections = counts.get(&listener.id).copied().unwrap_or(0);
            listener
        })
        .collect();
    Ok(Json(listeners))
}

async fn get_one(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Listener>> {
    Ok(Json(fetch_listener(&state, &id).await?))
}

async fn create(State(state): State<AppState>, Json(input): Json<ListenerInput>) -> AppResult<Json<Listener>> {
    validate_port(input.port)?;
    if bind_port_collision(&state.pool, &input.bind, input.port, None).await? {
        return Err(AppError::Conflict("listener_bind_conflict".to_string()));
    }
    let id = format!("lst-{}", Uuid::new_v4());
    sqlx::query(
        "INSERT INTO listeners (id, name, protocol, bind, port, enabled, default_action, auth_enabled, auth_username, auth_password, status, connections)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'down', 0)",
    )
    .bind(&id)
    .bind(&input.name)
    .bind(input.protocol.as_str())
    .bind(&input.bind)
    .bind(input.port)
    .bind(input.enabled)
    .bind(input.default_action.as_str())
    .bind(input.auth.enabled)
    .bind(&input.auth.username)
    .bind(&input.auth.password)
    .execute(&state.pool)
    .await?;
    // A new listener is down until Apply makes the supervisor bind it.
    Ok(Json(fetch_listener(&state, &id).await?))
}

async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<ListenerInput>,
) -> AppResult<Json<Listener>> {
    validate_port(input.port)?;
    if bind_port_collision(&state.pool, &input.bind, input.port, Some(&id)).await? {
        return Err(AppError::Conflict("listener_bind_conflict".to_string()));
    }
    let result = sqlx::query(
        "UPDATE listeners SET name = ?, protocol = ?, bind = ?, port = ?, enabled = ?, default_action = ?,
         auth_enabled = ?, auth_username = ?, auth_password = ?
         WHERE id = ?",
    )
    .bind(&input.name)
    .bind(input.protocol.as_str())
    .bind(&input.bind)
    .bind(input.port)
    .bind(input.enabled)
    .bind(input.default_action.as_str())
    .bind(input.auth.enabled)
    .bind(&input.auth.username)
    .bind(&input.auth.password)
    .bind(&id)
    .execute(&state.pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("not_found".to_string()));
    }
    // `status` is deliberately left as the supervisor last observed it.
    Ok(Json(fetch_listener(&state, &id).await?))
}

/// Cascade: this listener id drops out of every route entry's listener
/// list; an entry left with none is deleted outright (mirrors
/// `removeListener` in `useConfigStore.tsx`).
async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    let mut tx = state.pool.begin().await?;

    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM listeners WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("not_found".to_string()));
    }

    // Entries that reference this listener and would end up with zero
    // listeners once it's removed.
    let affected_entries: Vec<String> =
        sqlx::query_scalar("SELECT route_entry_id FROM route_entry_listeners WHERE listener_id = ?")
            .bind(&id)
            .fetch_all(&mut *tx)
            .await?;

    sqlx::query("DELETE FROM route_entry_listeners WHERE listener_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    for entry_id in affected_entries {
        let remaining: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM route_entry_listeners WHERE route_entry_id = ?",
        )
        .bind(&entry_id)
        .fetch_one(&mut *tx)
        .await?;
        if remaining == 0 {
            sqlx::query("DELETE FROM route_entries WHERE id = ?")
                .bind(&entry_id)
                .execute(&mut *tx)
                .await?;
        }
    }

    sqlx::query("DELETE FROM listeners WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
