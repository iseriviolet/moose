//! The model returns data, never executable code or renderer configuration.
use serde_json::{Value, json};
use std::collections::HashSet;

fn fields(v: &Value, allowed: &str) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| allowed.split_whitespace().any(|a| a == k)))
}
fn label(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        !s.trim().is_empty()
            && s.chars().count() <= 120
            && !s.contains(['<', '>', '\u{202e}'])
            && !s.chars().any(char::is_control)
    })
}
fn optional(v: &Value, k: &str, check: impl FnOnce(&Value) -> bool) -> bool {
    v.get(k).is_none_or(check)
}
fn number(v: &Value) -> bool {
    v.as_f64().is_some_and(|x| x.is_finite() && x.abs() <= 1e12)
}
fn range(v: &Value) -> bool {
    v.as_array()
        .is_some_and(|r| r.len() == 2 && r.iter().all(number) && r[0].as_f64() < r[1].as_f64())
}
fn list(v: &Value, min: usize, max: usize, check: impl FnMut(&Value) -> bool) -> bool {
    v.as_array()
        .is_some_and(|a| (min..=max).contains(&a.len()) && a.iter().all(check))
}
fn color(v: &Value) -> bool {
    matches!(v.as_str(), Some("moss" | "peach" | "wheat" | "heather"))
}

// Recognize a deliberately small math grammar. No property access, assignments,
// strings, general calls or user-defined functions. No evaluation on this side.
struct Math<'a> {
    rest: &'a str,
    variables: &'a HashSet<String>,
}
impl Math<'_> {
    fn take(&mut self, c: char) -> bool {
        self.rest = self.rest.trim_start();
        if let Some(t) = self.rest.strip_prefix(c) {
            self.rest = t;
            true
        } else {
            false
        }
    }
    fn expression(&mut self, depth: usize) -> bool {
        if depth > 24 {
            return false;
        }
        loop {
            if !self.take('-') {
                self.take('+');
            }
            if self.take('(') {
                if !self.expression(depth + 1) || !self.take(')') {
                    return false;
                }
            } else {
                let s = self.rest.trim_start();
                let n = s.bytes().take_while(u8::is_ascii_alphabetic).count();
                if n > 0 {
                    let n = if s.starts_with("log10") { 5 } else { n };
                    let name = &s[..n];
                    self.rest = &s[n..];
                    if matches!(
                        name,
                        "sin"
                            | "cos"
                            | "tan"
                            | "asin"
                            | "acos"
                            | "atan"
                            | "sqrt"
                            | "abs"
                            | "exp"
                            | "log"
                            | "ln"
                            | "log10"
                            | "floor"
                            | "ceil"
                            | "min"
                            | "max"
                            | "pow"
                    ) {
                        if !self.take('(') || !self.expression(depth + 1) {
                            return false;
                        }
                        if matches!(name, "min" | "max" | "pow")
                            && (!self.take(',') || !self.expression(depth + 1))
                        {
                            return false;
                        }
                        if !self.take(')') {
                            return false;
                        }
                    } else if !self.variables.contains(name) {
                        return false;
                    }
                } else {
                    let n = s
                        .bytes()
                        .take_while(|b| b.is_ascii_digit() || *b == b'.')
                        .count();
                    if n == 0 || !s[..n].parse::<f64>().is_ok_and(f64::is_finite) {
                        return false;
                    }
                    self.rest = &s[n..];
                }
            }
            if !['+', '-', '*', '/', '^'].iter().any(|&op| self.take(op)) {
                return true;
            }
        }
    }
}
fn plot(spec: &Value, surface: bool) -> bool {
    let keys = if surface {
        "xRange yRange xLabel yLabel zLabel sliders expr"
    } else {
        "xRange yRange xLabel yLabel sliders curves points asymptotes"
    };
    if !fields(spec, keys)
        || !range(&spec["xRange"])
        || !range(&spec["yRange"])
        || !optional(spec, "zLabel", label)
    {
        return false;
    }
    let mut vars: HashSet<_> = ["x", "pi", "e"].map(String::from).into_iter().collect();
    if surface {
        vars.insert("y".into());
    }
    if !optional(spec, "sliders", |v| {
        list(v, 0, 8, |s| {
            let Some(name) = s["name"].as_str() else {
                return false;
            };
            if !fields(s, "name label min max step value")
                || !optional(s, "label", label)
                || name.len() != 1
                || !name.bytes().all(|b| b.is_ascii_lowercase())
                || !vars.insert(name.into())
                || !["min", "max", "step", "value"]
                    .iter()
                    .all(|&k| number(&s[k]))
            {
                return false;
            }
            let [a, b, step, value] =
                ["min", "max", "step", "value"].map(|k| s[k].as_f64().unwrap());
            a < b
                && step > 0.
                && step <= b - a
                && (b - a) / step <= 100000.
                && (a..=b).contains(&value)
        })
    }) {
        return false;
    }
    let expr = |v: &Value| {
        v.as_str().is_some_and(|s| {
            let mut parser = Math {
                rest: s,
                variables: &vars,
            };
            s.len() <= 512 && s.is_ascii() && parser.expression(0) && parser.rest.trim().is_empty()
        })
    };
    if surface {
        return expr(&spec["expr"]);
    }
    list(&spec["curves"], 1, 12, |c| {
        fields(c, "expr label color dashed")
            && expr(&c["expr"])
            && optional(c, "label", label)
            && optional(c, "color", color)
            && optional(c, "dashed", Value::is_boolean)
    }) && optional(spec, "points", |v| {
        list(v, 0, 128, |p| {
            fields(p, "x y label style")
                && number(&p["x"])
                && number(&p["y"])
                && optional(p, "label", label)
                && optional(p, "style", |s| {
                    matches!(s.as_str(), Some("open" | "filled"))
                })
        })
    }) && optional(spec, "asymptotes", |v| {
        list(v, 0, 16, |a| {
            fields(a, "axis value label")
                && matches!(a["axis"].as_str(), Some("x" | "y"))
                && number(&a["value"])
                && optional(a, "label", label)
        })
    })
}
fn chart(spec: &Value) -> bool {
    fields(spec, "chartType series xLabel yLabel")
        && matches!(spec["chartType"].as_str(), Some("line" | "bar" | "scatter"))
        && list(&spec["series"], 1, 12, |s| {
            fields(s, "label color points")
                && label(&s["label"])
                && optional(s, "color", color)
                && list(&s["points"], 1, 512, |p| {
                    fields(p, "x y") && (number(&p["x"]) || label(&p["x"])) && number(&p["y"])
                })
        })
}
fn diagram(spec: &Value) -> bool {
    let mut ids = HashSet::new();
    fields(spec, "direction nodes edges")
        && matches!(spec["direction"].as_str(), Some("LR" | "TD"))
        && list(&spec["nodes"], 1, 64, |n| {
            let Some(id) = n["id"].as_str() else {
                return false;
            };
            fields(n, "id label")
                && label(&n["label"])
                && (1..=32).contains(&id.len())
                && id.starts_with(|c: char| c.is_ascii_alphabetic())
                && !matches!(id, "constructor" | "prototype" | "end")
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && ids.insert(id.to_string())
        })
        && list(&spec["edges"], 0, 128, |e| {
            fields(e, "from to label")
                && optional(e, "label", label)
                && ["from", "to"]
                    .iter()
                    .all(|&k| e[k].as_str().is_some_and(|s| ids.contains(s)))
        })
}
// Only simple, directed flowcharts are accepted as raw text. Reject directives,
// click actions, URLs, HTML, styling, escaped entities and implicit commands.
fn flowchart(raw: &str) -> bool {
    fn node(s: &str) -> bool {
        let s = s.trim();
        let id = if let Some((id, label)) = s.split_once('[') {
            let Some(label) = label.strip_suffix(']') else {
                return false;
            };
            if label.trim().is_empty()
                || label.len() > 120
                || !label
                    .chars()
                    .all(|c| c.is_alphanumeric() || " _-.,()".contains(c))
            {
                return false;
            }
            id
        } else {
            s
        };
        id.len() <= 32
            && id.starts_with(|c: char| c.is_ascii_alphabetic())
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            && !matches!(
                id,
                "end" | "click" | "classDef" | "style" | "constructor" | "prototype"
            )
    }
    let mut lines = raw.trim().lines();
    if !matches!(
        lines.next().map(str::trim),
        Some("flowchart TD" | "flowchart LR" | "graph TD" | "graph LR")
    ) {
        return false;
    }
    let mut count = 0;
    for line in lines {
        let Some((from, to)) = line.split_once("-->") else {
            return false;
        };
        if !node(from) || !node(to) {
            return false;
        }
        count += 1;
    }
    (1..=64).contains(&count)
}
fn parse(text: &str, index: usize) -> Option<Value> {
    let block: Value = serde_json::from_str(text).ok()?;
    let kind = block["kind"].as_str()?;
    let spec = &block["spec"];
    if !fields(&block, "kind title spec")
        || !label(&block["title"])
        || !optional(spec, "xLabel", label)
        || !optional(spec, "yLabel", label)
    {
        return None;
    }
    let serialized = match (kind, spec.as_str()) {
        ("mermaid", Some(raw)) => raw.to_string(),
        _ => serde_json::to_string(spec).ok()?,
    };
    if serialized.len() > 16384
        || !match kind {
            "plot2d" | "plot3d" => plot(spec, kind == "plot3d"),
            "chart" => chart(spec),
            "mermaid" => spec.as_str().map_or_else(|| diagram(spec), flowchart),
            _ => false,
        }
    {
        return None;
    }
    Some(json!({"kind":kind,"title":block["title"],"id":format!("v{index}"),"spec":serialized}))
}

fn find_tag(text: &str) -> Option<(usize, usize)> {
    const TAG: &str = "moose-visual";
    let mut offset = 0;
    while let Some(pos) = text[offset..].find("```") {
        let start = offset + pos;
        let after = &text[start + 3..];
        let spaces = after
            .bytes()
            .take_while(|b| matches!(b, b' ' | b'\t'))
            .count();
        let rest = &after[spaces..];
        if rest
            .get(..TAG.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(TAG))
            && rest
                .as_bytes()
                .get(TAG.len())
                .is_none_or(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b'{'))
        {
            return Some((start, start + 3 + spaces + TAG.len()));
        }
        offset = start + 3;
    }
    None
}

// Strip before resolving citations. Unclosed fences consume the remaining model output.
pub(super) fn extract(text: &str) -> (String, Vec<Value>) {
    let mut prose = String::new();
    let mut visuals = vec![];
    let mut rest = text;
    while let Some((start, end)) = find_tag(rest) {
        prose.push_str(&rest[..start]);
        let body = &rest[end..];
        let Some((raw, tail)) = body.split_once("```") else {
            rest = "";
            break;
        };
        if find_tag(&body[raw.len()..]).is_some_and(|(s, _)| s == 0) {
            rest = &body[raw.len()..];
            continue;
        }
        let payload = match raw.split_once('\n') {
            Some((info, lines)) if !info.contains('{') => lines,
            _ => raw,
        }
        .trim();
        if visuals.len() < 3
            && let Some(v) = parse(payload, visuals.len() + 1)
        {
            visuals.push(v)
        }
        rest = tail;
        if prose.ends_with('\n') && rest.starts_with("\r\n") {
            rest = &rest[2..]
        } else if prose.ends_with('\n') && rest.starts_with('\n') {
            rest = &rest[1..]
        }
    }
    prose.push_str(rest);
    (prose, visuals)
}
