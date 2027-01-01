use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;

const SERVICE: &str = "io.github.Lucenx9.PlasmaPods";
const USAGE: &str = "plasmapods-cli status | diagnostics | connect | disconnect
plasmapods-cli history clear|off|erase-all
plasmapods-cli mode off|anc|transparency|adaptive
plasmapods-cli profile save|apply|delete music|work|travel|gaming
plasmapods-cli rule music|work|travel|gaming APP_ID|-
plasmapods-cli volume 0..100 | mute 0|1 | output";

fn index(value: &str, options: &[&str]) -> Result<String> {
    options
        .iter()
        .position(|v| *v == value)
        .map(|i| (i + 1).to_string())
        .context(USAGE)
}

fn command(args: &[&str]) -> Result<(&'static str, String)> {
    let slot = |s| index(s, &["music", "work", "travel", "gaming"]);
    Ok(match args {
        ["mode", mode] => (
            "mode",
            index(mode, &["off", "anc", "transparency", "adaptive"])?,
        ),
        ["profile", action, profile] => {
            let key = match *action {
                "save" => "profileSave",
                "apply" => "profileApply",
                "delete" => "profileDelete",
                _ => bail!(USAGE),
            };
            (key, slot(profile)?)
        }
        ["rule", profile, app] => {
            let app = match *app {
                "-" => "",
                id if plasmapods::audio::application_id(id).is_some() => id,
                _ => bail!(USAGE),
            };
            ("profileRule", format!("{}:{app}", slot(profile)?))
        }
        ["history", "clear"] => ("clearHistory", "1".into()),
        ["history", "off"] => ("history", "0".into()),
        ["history", "erase-all"] => ("eraseAllHistory", "1".into()),
        ["connect"] => ("connect", "1".into()),
        ["disconnect"] => ("disconnect", "1".into()),
        ["output"] => ("output", "1".into()),
        ["volume", value] if value.parse::<u8>().is_ok_and(|n| n <= 100) => {
            ("volume", value.to_string())
        }
        ["mute", value @ ("0" | "1")] => ("mute", value.to_string()),
        _ => bail!(USAGE),
    })
}

fn report(state: &Value, diagnostics: bool) -> Value {
    let device = &state["device"];
    let mut result = json!({
        "demo": state["demo"], "status": state["status"], "model": device["model"]["number"],
        "headphones": device["headphones"], "default_output": state["default_output"],
    });
    if diagnostics {
        let count = if device["headphones"] == true { 1 } else { 3 };
        result["battery_readings"] = json!(
            (0..count)
                .map(|i: usize| device["levels"][i].is_number())
                .collect::<Vec<_>>()
        );
        result["wear_sensor_seen"] = json!(device["worn"].is_number());
        result["audio_output_seen"] = json!(state["volume"].is_number());
        result["settings_seen"] = json!(
            device["settings"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.keys())
                .collect::<Vec<_>>()
        );
        result["battery_provider_unavailable"] = state["battery_unavailable"].clone();
    } else {
        result["mode"] = device["settings"]["mode"].clone();
        for key in ["levels", "charging", "optimized"] {
            result[key] = device[key].clone();
        }
        result["pending"] = match device["pendingEdits"].get("mode") {
            Some(mode) if mode["state"] == "sent" => mode["value"].clone(),
            Some(_) => Value::Null,
            None => state["pending"].clone(),
        };
        for key in ["volume", "muted", "codec"] {
            result[key] = state[key].clone();
        }
    }
    result
}

async fn run(args: &[&str]) -> Result<()> {
    let action = match args {
        [] | ["status"] | ["diagnostics"] => None,
        _ => Some(command(args)?),
    };
    let bus = zbus::Connection::session().await?;
    let api = zbus::Proxy::new(&bus, SERVICE, "/PlasmaPods", SERVICE).await?;
    let raw: String = api
        .call("Wait", &("",))
        .await
        .context("PlasmaPods service unavailable")?;
    let state: Value = serde_json::from_str(&raw)?;
    if let Some((key, value)) = action {
        if key == "eraseAllHistory" {
            let _: String = api.call("Set", &(key, value)).await?;
            return Ok(());
        }
        let current = state["current"]
            .as_str()
            .context("Select a pair in PlasmaPods first")?;
        let _: String = api.call("SetFor", &(current, key, value)).await?;
    } else {
        println!(
            "{}",
            serde_json::to_string_pretty(&report(&state, args == ["diagnostics"]))?
        );
    }
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    if matches!(args.as_slice(), ["--help" | "-h" | "help"]) {
        println!("{USAGE}");
        return Ok(());
    }
    tokio::time::timeout(Duration::from_secs(15), run(&args))
        .await
        .context("Service timed out")?
}

#[test]
fn status_falls_back_to_pending_only_without_a_mode_edit() {
    let mut state = json!({"pending": 2, "device": {}});
    assert_eq!(report(&state, false)["pending"], 2);
    state["device"]["pendingEdits"] = json!({"press": {"state": "sent", "value": 1}});
    assert_eq!(report(&state, false)["pending"], 2);
    state["device"]["pendingEdits"]["mode"] = json!({"state": "sent", "value": 3});
    assert_eq!(report(&state, false)["pending"], 3);
    state["device"]["pendingEdits"]["mode"]["state"] = json!("unconfirmed");
    assert_eq!(report(&state, false)["pending"], Value::Null);
}
