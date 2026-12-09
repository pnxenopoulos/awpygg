use awpygg::Demo;
use std::{env, fs, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !(2..=3).contains(&args.len()) {
        return Err("usage: export INPUT.dem OUTPUT_DIR [SPATIAL_DIR]".into());
    }
    let dir = Path::new(&args[1]);
    fs::create_dir_all(dir)?;
    let mut demo = Demo::new(fs::read(&args[0])?)?;
    let index = if let Some(data) = args.get(2) {
        let map = demo.map_name()?;
        let data = Path::new(data);
        demo.index_with_map(
            &fs::read(data.join(format!("{map}.nav")))?,
            &fs::read(data.join(format!("{map}.mesh")))?,
        )?
    } else {
        demo.index()?
    };
    fs::write(dir.join("index.json"), index)?;
    fs::write(dir.join("frames.bin"), demo.frames()?)?;
    Ok(())
}
