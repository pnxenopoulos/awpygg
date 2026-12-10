//! Export the same planted-C4 and movement observations used by the viewer.
use awpy::Parser;
use std::{env, fs, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() != 2 {
        return Err("usage: win_context DEMO NAV_DIRECTORY".into());
    }
    let parser = Parser::from_file(Path::new(&args[0]))?;
    let map = parser.file_header()?.map_name.unwrap_or_default();
    let nav_path = Path::new(&args[1]).join(format!("{map}.nav"));
    let nav = if Path::new(&map).file_name().and_then(|s| s.to_str()) == Some(&map)
        && nav_path.is_file()
    {
        fs::read(nav_path)?
    } else {
        Vec::new()
    };
    let bombs = parser.bomb()?;
    let rounds = awpygg::postplant::live_rounds(&parser, &parser.rounds()?, &bombs)?;
    let states = awpygg::postplant::collect(&parser, &rounds, &bombs, &nav)?;
    serde_json::to_writer(std::io::stdout().lock(), &states)?;
    Ok(())
}
