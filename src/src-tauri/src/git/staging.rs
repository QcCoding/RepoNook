use super::{commits::PrivateIndex, *};
use flate2::{write::DeflateEncoder, Compression};

pub(super) const LARGE_FILE: u64 = 64 * 1024 * 1024;
const SAMPLE: usize = 64 * 1024;

enum Storage {
    Git,
    Binary { skip_compression: bool },
    Lfs,
}

struct LargeFile<'a> {
    name: &'a str,
    size: u64,
    storage: Storage,
}

fn storage(path: &Path, name: &str, size: u64) -> AppResult<Storage> {
    let attrs = run(
        path,
        [
            "check-attr",
            "-z",
            "filter",
            "text",
            "crlf",
            "eol",
            "ident",
            "working-tree-encoding",
            "--",
            name,
        ],
        "无法检查大文件的 Git 属性",
    )?;
    let fields: Vec<_> = attrs.stdout.split(|&b| b == 0).collect();
    let mut attrs = fields.chunks_exact(3);
    if attrs
        .clone()
        .any(|attr| attr[1] == b"filter" && attr[2] == b"lfs")
    {
        if optional(path, &["config", "--get", "filter.lfs.process"]).is_empty()
            && optional(path, &["config", "--get", "filter.lfs.clean"]).is_empty()
        {
            return Err(AppError::new(
                "Git LFS 过滤器尚未启用，暂存区未更改",
                format!(
                    "{name}\n请安装 Git LFS，在仓库根目录运行 git lfs install --local 后重试。"
                ),
            ));
        }
        return Ok(Storage::Lfs);
    }

    // Git for Windows uses 32-bit unsigned long for loose object lengths and
    // pack header decoding. A successful add can silently store a shorter blob.
    if cfg!(any(windows, target_pointer_width = "32")) && size > u32::MAX as u64 {
        let quoted = name.replace('\'', "''");
        return Err(AppError::new(
            "单个文件达到 4 GiB，请先配置 Git LFS",
            format!(
                "{name}（{size} 字节）\n当前平台的 Git 可能截断此文件或无法读回。暂存区未更改。\n\
                 请确认远程仓库支持该大小的 Git LFS 文件，然后在仓库根目录用 PowerShell 运行\n\
                 git lfs install --local\ngit lfs track --filename -- '{quoted}'\n\
                 刷新后将 .gitattributes 和文件一起暂存。"
            ),
        ));
    }
    if attrs.any(|attr| !matches!(attr[2], b"unspecified" | b"unset")) {
        return Ok(Storage::Git);
    }

    // Only bypass implicit CRLF autodetection for unfiltered binary input.
    // Sample a bounded prefix so compressible binaries still get compression.
    let mut sample = vec![0; SAMPLE];
    fs::File::open(changes::selected_path(path, name)?)?.read_exact(&mut sample)?;
    if !sample[..8192].contains(&0) {
        return Ok(Storage::Git);
    }
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&sample)?;
    let skip_compression = encoder.finish()?.len() >= SAMPLE * 98 / 100;
    Ok(Storage::Binary { skip_compression })
}

fn valid_lfs_pointer(pointer: &str, size: u64) -> bool {
    let expected = format!("size {size}");
    pointer.starts_with("version https://git-lfs.github.com/spec/v1\n")
        && pointer.lines().any(|line| line == expected)
        && pointer.lines().any(|line| {
            line.strip_prefix("oid sha256:")
                .is_some_and(|oid| oid.len() == 64 && oid.bytes().all(|b| b.is_ascii_hexdigit()))
        })
}

impl LargeFile<'_> {
    fn stage(
        &self,
        path: &Path,
        index: &PrivateIndex,
        task: Option<&GitTask>,
        label: &str,
    ) -> AppResult<ActionResult> {
        let mut command = index.command(path);
        match self.storage {
            Storage::Binary { skip_compression } => {
                // Stream directly into a pack instead of mapping the entire file.
                command.args([
                    "-c",
                    "core.autocrlf=false",
                    "-c",
                    "core.bigFileThreshold=32m",
                ]);
                if skip_compression {
                    command.args(["-c", "pack.compression=0"]);
                }
            }
            Storage::Lfs => {
                command.args(["-c", "filter.lfs.required=true"]);
            }
            Storage::Git => {}
        }
        let result = tasks::local(path, command.args(["add", "--", self.name]), task, label)?;
        if !matches!(self.storage, Storage::Git) {
            self.verify(path, index)?;
        }
        Ok(result)
    }

    fn verify(&self, path: &Path, index: &PrivateIndex) -> AppResult<()> {
        let entry = format!(":0:{}", self.name);
        let read = |kind| {
            checked(
                index
                    .command(path)
                    .args(["cat-file", kind, &entry])
                    .output()?,
                "无法读回大文件的暂存版本",
            )
        };
        let length = string(&read("-s")?).parse::<u64>().ok();
        if matches!(self.storage, Storage::Lfs) {
            if length.is_some_and(|size| size <= 1024)
                && valid_lfs_pointer(&string(&read("blob")?), self.size)
            {
                return Ok(());
            }
            return Err(AppError::new(
                "Git LFS 指针校验失败，暂存区未更改",
                self.name,
            ));
        }
        if length != Some(self.size) {
            return Err(AppError::new("大文件大小校验失败，暂存区未更改", self.name));
        }
        Ok(())
    }
}

pub(super) fn add<'a>(
    path: &Path,
    files: impl IntoIterator<Item = &'a str>,
    index: Option<&PrivateIndex>,
    task: Option<&GitTask>,
    label: &str,
) -> AppResult<ActionResult> {
    let mut ordinary = Vec::new();
    let mut large = Vec::new();
    for name in files {
        match fs::symlink_metadata(path.join(name)) {
            Ok(meta) if meta.is_file() && meta.len() >= LARGE_FILE => {
                large.push(LargeFile {
                    name,
                    size: meta.len(),
                    storage: storage(path, name, meta.len())?,
                });
            }
            Err(error)
                if !matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                return Err(error.into())
            }
            _ => ordinary.push(name),
        }
    }
    if large.is_empty() && index.is_none() {
        return action(
            output_with_paths(git_command(Some(path)).arg("add"), ordinary)?,
            label,
        );
    }

    // All commands in a mixed selection must succeed before changing the real index.
    let owned = if index.is_none() {
        Some(PrivateIndex::new(path)?)
    } else {
        None
    };
    let index = index.or(owned.as_ref()).expect("private index");
    let mut result = success(label);
    if !ordinary.is_empty() {
        let list_path = index.draft.with_file_name("add-paths");
        let mut list = std::io::BufWriter::new(fs::File::create_new(&list_path)?);
        for name in ordinary {
            list.write_all(name.as_bytes())?;
            list.write_all(&[0])?;
        }
        list.flush()?;
        let mut arg = std::ffi::OsString::from("--pathspec-from-file=");
        arg.push(list_path);
        result = tasks::local(
            path,
            index
                .command(path)
                .arg("add")
                .arg(arg)
                .arg("--pathspec-file-nul"),
            task,
            label,
        )?;
    }
    for (i, file) in large.iter().enumerate() {
        if let Some(task) = task {
            task.send(format!(
                "暂存大文件 {}/{} · {} MiB · {}\n",
                i + 1,
                large.len(),
                file.size / (1024 * 1024),
                file.name
            ));
        }
        let added = file.stage(path, index, task, label)?;
        for (log, text) in [
            (&mut result.stdout, added.stdout),
            (&mut result.stderr, added.stderr),
        ] {
            if !log.is_empty() && !text.is_empty() {
                log.push('\n');
            }
            log.push_str(&text);
        }
    }
    if task.is_some_and(GitTask::cancelled) {
        return Err(AppError::new("已取消暂存", "暂存区未更改"));
    }
    if let Some(owned) = owned {
        owned.publish()?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_incompressible_unfiltered_binary_samples_skip_compression() {
        use sha2::{Digest, Sha256};
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        run(root, ["init"], "init").unwrap();
        let name = "payload.dat";
        let file = root.join(name);
        let classify = || storage(root, name, LARGE_FILE).unwrap();
        fs::write(&file, vec![b'a'; SAMPLE]).unwrap();
        assert!(matches!(classify(), Storage::Git));
        fs::write(&file, vec![0; SAMPLE]).unwrap();
        assert!(matches!(
            classify(),
            Storage::Binary {
                skip_compression: false
            }
        ));

        let mut bytes = vec![0; SAMPLE];
        for (i, chunk) in bytes.chunks_exact_mut(32).enumerate() {
            chunk.copy_from_slice(&Sha256::digest(i.to_le_bytes()));
        }
        bytes[0] = 0;
        fs::write(file, bytes).unwrap();
        assert!(matches!(
            classify(),
            Storage::Binary {
                skip_compression: true
            }
        ));
        fs::write(root.join(".gitattributes"), "*.dat text eol=lf\n").unwrap();
        assert!(matches!(classify(), Storage::Git));
    }

    #[test]
    fn large_lfs_pointers_require_the_full_file_size_and_a_sha256_oid() {
        let size = (1u64 << 33) + 12;
        let pointer = format!(
            "version https://git-lfs.github.com/spec/v1\noid sha256:{}\nsize {size}\n",
            "a".repeat(64)
        );
        assert!(valid_lfs_pointer(&pointer, size));
        assert!(!valid_lfs_pointer(&pointer, 12));
        assert!(!valid_lfs_pointer(
            &pointer.replace("sha256:", "sha256:?"),
            size
        ));
    }

    #[test]
    #[cfg(any(windows, target_pointer_width = "32"))]
    fn large_unfiltered_files_at_four_gib_require_lfs_before_reading_contents() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        run(root, ["init"], "init").unwrap();
        let name = "team's backup [1].zip";
        let err = storage(root, name, 1 << 32).err().unwrap();
        assert!(err.message.contains("4 GiB"));
        assert!(err
            .details
            .contains("git lfs track --filename -- 'team''s backup [1].zip'"));
        fs::write(root.join(".gitattributes"), "*.zip filter=lfs -text\n").unwrap();
        run(
            root,
            ["config", "filter.lfs.process", "git-lfs filter-process"],
            "config",
        )
        .unwrap();
        assert!(matches!(storage(root, name, 1 << 32), Ok(Storage::Lfs)));
    }
}
