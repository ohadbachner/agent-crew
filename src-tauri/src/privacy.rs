//! The native payload and the browser mock share the same credential patterns.
use once_cell::sync::Lazy;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::borrow::Cow;

static SECRET: Lazy<Regex> = Lazy::new(|| {
    let rules: Vec<String> =
        serde_json::from_str(include_str!("../../src/redaction.json")).unwrap();
    Regex::new(&format!("(?i){}", rules.join("|"))).unwrap()
});

/// Keep the header or assignment label (captures 1 and 2). Mask the entire value.
pub fn redact(text: &str) -> Cow<'_, str> {
    SECRET.replace_all(text, "${1}${2}••••")
}

pub fn mask(text: &mut String) {
    if let Cow::Owned(safe) = redact(text) {
        *text = safe;
    }
}

/// Identifiers and paths must still compare consistently after masking. Avoid
/// merging unrelated sessions or flagging two different files as the same file.
pub fn mask_key(key: &mut String) {
    if let Cow::Owned(safe) = redact(key) {
        if safe != *key {
            let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
            *key = format!("{safe}#{}", &digest[..12]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_credentials_in_text_commands_and_json() {
        for input in [
            "Bearer Example.value-123",
            "xoxb-synthetic-only",
            "lin_api_synthetic-only",
            "github_pat_synthetic-only",
            "AIzaSyntheticExampleValue01234567890123",
            "0123456789abcdef0123456789abcdef01234567",
            "OPENAI_API_KEY=example-value",
            r#"{"access_token":"value with spaces"}"#,
            "https://example.org/?token=example-value&mode=1",
        ] {
            let masked = redact(input);
            assert!(
                masked.contains("••••") && !masked.contains("value"),
                "{input}"
            );
            assert_eq!(redact(&masked), masked);
        }
        let text = "Fix OHA-161 in src/auth/token.ts — 132 tokens";
        assert_eq!(redact(text), text);
    }

    #[test]
    fn masks_mixed_credentials_without_losing_surrounding_context() {
        let text = "OHA-161 • Authorization: Bearer example.test-123\nAPI_KEY=demo-value&mode=1";
        assert_eq!(
            redact(text),
            "OHA-161 • Authorization: Bearer ••••\nAPI_KEY=••••&mode=1"
        );
        assert_eq!(redact("password='two words' test"), "password=•••• test");
        assert_eq!(
            redact("Authorization: Basic ZmFrZS10ZXN0"),
            "Authorization: Basic ••••"
        );
        assert_eq!(
            crate::model::issue_ids_in("API_KEY=OHA-999 Fix OHA-161"),
            ["OHA-161"]
        );
    }

    #[test]
    fn protected_keys_stay_distinct_and_stable() {
        let key = |s: &str| {
            let mut key = format!("src/sk-{s}/index.ts");
            mask_key(&mut key);
            key
        };
        assert_ne!(key("syntheticOne"), key("syntheticTwo"));
        assert_eq!(key("syntheticOne"), key("syntheticOne"));
        assert!(!key("syntheticOne").contains("synthetic"));
    }
}
