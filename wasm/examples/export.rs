use awpygg::Demo;
use std::{env, fs, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() != 2 {
        return Err("usage: export INPUT.dem OUTPUT_DIR".into());
    }
    let dir = Path::new(&args[1]);
    fs::create_dir_all(dir)?;
    let mut demo = Demo::new(fs::read(&args[0])?)?;
    fs::write(dir.join("index.json"), demo.index()?)?;
    fs::write(dir.join("frames.bin"), demo.frames()?)?;
    Ok(())
}
