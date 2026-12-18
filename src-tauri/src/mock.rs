//! Test-only single-request HTTP server. Binds exclusively to loopback.
use crate::providers::Api;
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread::{self, JoinHandle},
    time::Duration,
};
pub fn reply(status: u16, value: Value) -> (Api, JoinHandle<(String, Vec<u8>)>) {
    reply_raw(status, "application/json", vec![value.to_string()])
}
pub fn reply_raw(
    status: u16,
    content_type: &'static str,
    chunks: Vec<String>,
) -> (Api, JoinHandle<(String, Vec<u8>)>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let api = Api::local(listener.local_addr().unwrap());
    let t = thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
        let mut reader = BufReader::new(&mut s);
        let mut headers = String::new();
        let mut n = 0;
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(size) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                n = size.trim().parse().unwrap();
            }
            headers.push_str(&line);
        }
        let mut body = vec![0; n];
        reader.read_exact(&mut body).unwrap();
        let multi = chunks.len() > 1;
        let _ = write!(
            s,
            "HTTP/1.1 {status} fixture\r\nContent-Type: {content_type}\r\nConnection: close\r\n\r\n"
        );
        let _ = s.flush();
        for (i, chunk) in chunks.iter().enumerate() {
            if i > 0 && multi {
                thread::sleep(Duration::from_millis(12));
            }
            if s.write_all(chunk.as_bytes()).is_err() || s.flush().is_err() {
                break;
            }
        }
        (headers, body)
    });
    (api, t)
}
pub fn run(f: impl std::future::Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}
