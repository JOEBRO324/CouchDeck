use std::time::Instant;

struct Program {
    name: String,
    dir: String,
    exe: String,
}

fn programs(text: &str) -> Vec<Program> {
    let mut list = Vec::new();
    let (mut name, mut dir, mut exe, mut hidden) = ("", "", "", false);
    let mut end = |name: &mut &str, dir: &mut &str, exe: &mut &str, hidden: &mut bool| {
        if !name.is_empty() && !*hidden {
            list.push(Program { name: name.to_string(), dir: dir.trim_end_matches('\\').to_lowercase(), exe: exe.to_lowercase() });
        }
        (*name, *dir, *exe, *hidden) = ("", "", "", false);
    };
    for line in text.lines() {
        if line.starts_with("HKEY_") {
            end(&mut name, &mut dir, &mut exe, &mut hidden);
            continue;
        }
        let Some(rest) = line.strip_prefix("    ") else { continue };
        let Some((key, rest)) = rest.split_once("    ") else { continue };
        let Some((_, value)) = rest.split_once("    ") else { continue };
        match key {
            "DisplayName" => name = value,
            "InstallLocation" => dir = value,
            "DisplayIcon" => exe = value.split_once(',').map_or(value, |p| p.0),
            "SystemComponent" => hidden = value == "0x1",
            _ => {}
        }
    }
    end(&mut name, &mut dir, &mut exe, &mut hidden);
    list
}

fn owned(paths: &[String], dirs: &[String], names: &[String]) -> usize {
    let mut n = 0;
    for p in paths {
        let low = p.to_lowercase();
        let file = low.rsplit('\\').next().unwrap_or("");
        if names.iter().any(|x| x == file) || dirs.iter().any(|d| low.starts_with(d.as_str())) {
            n += 1;
        }
    }
    n
}

fn lines(path: &str) -> Vec<String> {
    std::fs::read_to_string(path).unwrap().lines().map(str::to_string).collect()
}

fn main() {
    let at = std::env::args().nth(1).unwrap_or(".".into());
    let text = std::fs::read_to_string(format!("{at}/reg.txt")).unwrap();
    let paths = lines(&format!("{at}/paths.txt"));
    let dirs: Vec<String> = lines(&format!("{at}/games.txt")).iter().map(|d| d.to_lowercase()).collect();
    let names = vec!["nothing.exe".to_string(), "game.exe".to_string()];
    let (t, mut check) = (Instant::now(), 0);
    for _ in 0..40 {
        let l = programs(&text);
        check += l.len() + l.iter().map(|p| p.name.len() + p.dir.len() + p.exe.len()).sum::<usize>();
    }
    let parse = t.elapsed();
    let t = Instant::now();
    let mut found = 0;
    for _ in 0..40 {
        found += owned(&paths, &dirs, &names);
    }
    println!("registry {:.1} ms, paths {:.1} ms, check {check} {found}", parse.as_secs_f64() * 1000.0, t.elapsed().as_secs_f64() * 1000.0);
}
