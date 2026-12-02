# Native gap: OCI tools unpack the image but cannot check the portfolio's file contract.

import argparse
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import unquote, urljoin, urlsplit


OCI = "application/vnd.oci.image."
LEGACY_PLATFORM = "linux/amd64"
PLATFORMS = {LEGACY_PLATFORM, "linux/arm64"}
SHA256 = re.compile(r"sha256:[0-9a-f]{64}")
WEB_ROOT = "var/www/public_html"
HOST = "sebastienkeroack.com"
# Published archives keep their original file contract after the runtime migration.
LEGACY_NGINX = {
    "etc/nginx/nginx.conf": "6bbffc1ad4298a794389dc0b1a5fe8b8488ad69cd4ee49595ab17ba76c1c5cef",
    "etc/nginx/http.conf": "0369270c34e98d6cb25563bea2b9bf0e0c5c5f3d483c5aca1127cdaac1f4947d",
    "etc/nginx/server.conf": "820815bce03867e445a03b01c3dbd0558973151a885de4d06fb522a24a89d6a3",
}
LEGACY_IPV4 = "08d352b41f5cfcc22ec87d5cb1b685329363aa0909a80ec518ac309fb0dbf252"
LOCALIZED_PAGES = {
    "about.html": ("h2", "SOFTWARE DEVELOPER", "DÉVELOPPEUR LOGICIEL"),
    "404.html": (
        "h1",
        "Sorry, the page you are looking for could not be found!",
        "Désolé, la page que vous recherchez est introuvable!",
    ),
    "experience/experience.html": ("h1", "Professional experience", "Expérience professionnelle"),
    "projects/projects.html": ("h1", "Personal projects", "Projets personnels"),
    "contact/contact.html": ("h1", "Contact", "Contact"),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


def platform_name(platform):
    return f"{platform.get('os')}/{platform.get('architecture')}"


def archive_manifests(path, expected, multi_platform):
    with tarfile.open(path, "r:") as archive:
        def member(name):
            matches = [entry for entry in archive.getmembers()
                       if entry.name.removeprefix("./") == name]
            require(len(matches) == 1 and matches[0].isfile(),
                    f"expected one regular archive member {name}")
            with archive.extractfile(matches[0]) as stream:
                return stream.read()

        def blob(descriptor, kind):
            digest = descriptor["digest"]
            require(SHA256.fullmatch(digest), f"expected a SHA-256 {kind} digest")
            raw = member("blobs/sha256/" + digest[7:])
            require(len(raw) == descriptor["size"],
                    f"{kind} size mismatch with the archive descriptor")
            require(hashlib.sha256(raw).hexdigest() == digest[7:], f"{kind} digest mismatch")
            return json.loads(raw)

        require(json.loads(member("oci-layout"))["imageLayoutVersion"] == "1.0.0",
                "expected OCI image layout version 1.0.0")
        layout_index = json.loads(member("index.json"))
        roots = layout_index["manifests"]
        kind = "index" if multi_platform else "manifest"
        media_type = OCI + kind + ".v1+json"
        require(layout_index["schemaVersion"] == 2 and len(roots) == 1
                and roots[0]["mediaType"] == media_type, f"expected exactly one OCI image {kind}")
        root = roots[0]
        require(root["digest"] == expected,
                f"{kind} digest mismatch: expected {expected}, found {root['digest']}")

        if multi_platform:
            index = blob(root, "index")
            require(index["schemaVersion"] == 2 and index.get("mediaType") == media_type,
                    "expected an OCI image index")
            members = index["manifests"]
            descriptors = {platform_name(member["platform"]): member for member in members}
            require(len(members) == len(PLATFORMS) and set(descriptors) == set(PLATFORMS)
                    and all(member["mediaType"] == OCI + "manifest.v1+json" for member in members),
                    "expected one OCI manifest each for linux/amd64 and linux/arm64")
        else:
            descriptors = {LEGACY_PLATFORM: root}
        return {platform: (descriptor, verify_config(blob, descriptor, platform))
                for platform, descriptor in descriptors.items()}


def verify_config(blob, descriptor, expected_platform):
    manifest = blob(descriptor, "manifest")
    require(manifest["schemaVersion"] == 2
            and manifest.get("mediaType", OCI + "manifest.v1+json") == OCI + "manifest.v1+json",
            "expected an OCI image manifest")
    config_descriptor = manifest["config"]
    require(config_descriptor["mediaType"] == OCI + "config.v1+json", "expected an OCI image config")
    config = blob(config_descriptor, "config")
    for platform in (descriptor.get("platform", config), config):
        require(platform_name(platform) == expected_platform, f"expected {expected_platform}")
    runtime = config["config"]
    require(runtime.get("User") == "65532:65532", "expected OCI user 65532:65532")
    entrypoint = runtime.get("Entrypoint")
    legacy = entrypoint == ["/usr/sbin/nginx"]
    require(legacy or (entrypoint == ["/usr/bin/tini", "--", "/usr/local/bin/portfolio-start"]
                       and runtime.get("Cmd") == ["/etc/portfolio/lighttpd.conf"]),
            "expected the Envoy static entrypoint")
    require("8080/tcp" in runtime.get("ExposedPorts", {}), "expected OCI port 8080/tcp")

    layers = manifest["layers"]
    require(len(layers) == len(config["rootfs"]["diff_ids"]) > 0,
            "expected one rootfs diff ID per layer")
    for layer in layers:
        media_type = layer["mediaType"]
        require(media_type in (OCI + "layer.v1.tar", OCI + "layer.v1.tar+gzip"),
                f"unsupported OCI layer media type: {media_type}")
    return legacy


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.tags = set()
        self.language = None
        self.contact_form = False
        self.contact_details = False
        self.unresolved_include = False
        self.headings = {"h1": set(), "h2": set()}
        self.heading = None
        self.heading_text = []
        self.inline_module = False
        self.assets = set()
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attributes):
        self.tags.add(tag)
        attrs = dict(attributes)
        if tag == "html":
            self.language = attrs.get("lang")
        if tag == "form" and attrs.get("id") == "contact-form":
            self.contact_form = True
        if attrs.get("id") == "contact-details":
            self.contact_details = True
        if tag in self.headings:
            self.heading, self.heading_text = tag, []
        if tag == "script":
            self.inline_module = attrs.get("type") == "module" and "src" not in attrs

        reference = None
        if tag in ("img", "script"):
            reference = attrs.get("src")
        elif tag == "link" and attrs.get("rel") in ("stylesheet", "icon", "apple-touch-icon"):
            reference = attrs.get("href")
        elif tag == "meta" and attrs.get("property") == "og:image":
            reference = attrs.get("content")
        if reference:
            self.assets.add(reference)
        if tag in ("img", "source"):
            self.assets.update(srcset_urls(attrs.get("srcset") or ""))

    def handle_endtag(self, tag):
        if tag == self.heading:
            self.headings[tag].add(" ".join("".join(self.heading_text).split()))
            self.heading = None
        if tag == "script":
            self.inline_module = False

    def handle_data(self, data):
        if self.heading:
            self.heading_text.append(data)
        if self.inline_module:
            for match in re.finditer(r"""\bfrom\s*(["'])([^"']+)\1""", data):
                self.assets.add(match[2])

    def handle_comment(self, comment):
        if comment.lstrip().startswith("#include"):
            self.unresolved_include = True


def srcset_urls(value):
    # A URL may contain commas. A trailing comma or the end of a descriptor separates candidates.
    while match := re.search(r"[^,\t\n\f\r ][^\t\n\f\r ]*", value):
        url = match[0]
        yield url.rstrip(",")
        value = value[match.end():]
        if not url.endswith(","):
            value = value.partition(",")[2]


def image_path(root, name):
    parts = Path(name).parts
    require(parts and not Path(name).is_absolute() and ".." not in parts,
            f"expected a path inside the image: {name}")
    for part in parts:
        root = root / part
        require(not root.is_symlink(), f"unexpected symlink in image path: {name}")
    return root


def walk_error(error):
    raise error


def verify_files(root, *, legacy=False, multi_platform=True):
    evidence = {}

    def observed(name):
        path = image_path(root, name)
        require(path.is_file() and path.stat().st_size > 0, f"missing or empty image file: /{name}")
        return path

    def record(name):
        if "/" + name not in evidence:
            with observed(name).open("rb") as stream:
                evidence["/" + name] = sha256(stream)
        return evidence["/" + name]

    if legacy:
        expected_contact = (True, False)
        contact_requirement = "the legacy contact form"
        for installed, expected in LEGACY_NGINX.items():
            allowed = {expected}
            if installed == "etc/nginx/server.conf" and not multi_platform:
                allowed.add(LEGACY_IPV4)
            require(record(installed) in allowed, f"/{installed} differs from the published config")
    else:
        expected_contact = (False, True)
        contact_requirement = "Contact details for the static profile"
        configs = Path(__file__).resolve().parent / "envoy"
        for source, installed in (
            ("envoy.yaml", "etc/portfolio/envoy.yaml"),
            ("lighttpd.conf", "etc/portfolio/lighttpd.conf"),
            ("start.sh", "usr/local/bin/portfolio-start"),
        ):
            require(record(installed) == hashlib.sha256((configs / source).read_bytes()).hexdigest(),
                    f"/{installed} differs from ci/envoy/{source}")
        for binary in ("usr/local/bin/envoy", "usr/sbin/lighttpd", "usr/bin/tini"):
            record(binary)
        require(not image_path(root, "etc/portfolio/fastcgi.conf").exists(),
                "unexpected FastCGI configuration in the static image")

    web = image_path(root, WEB_ROOT)
    require(web.is_dir(), f"missing web root: /{WEB_ROOT}")
    for directory, subdirectories, files in os.walk(web, onerror=walk_error):
        for name in subdirectories + files:
            path = Path(directory) / name
            require(not path.is_symlink(), f"unexpected symlink in web root: /{path.relative_to(root)}")
            require(not name.lower().endswith(".php"), f"unexpected PHP path: /{path.relative_to(root)}")
    require(not image_path(root, "var/www/core/php").exists(), "unexpected PHP tree: /var/www/core/php")

    for icon in ("favicon.ico", "favicon.svg"):
        record(f"{WEB_ROOT}/{icon}")
    pages = {"index.html": ("en", None), "404.html": ("en", None)}
    for lang, column in (("en", 1), ("fr", 2)):
        for name, headings in LOCALIZED_PAGES.items():
            pages[f"{lang}/{name}"] = (lang, (headings[0], headings[column]))

    for name, (lang, heading) in pages.items():
        image_name = f"{WEB_ROOT}/{name}"
        html = observed(image_name).read_bytes()
        evidence["/" + image_name] = hashlib.sha256(html).hexdigest()
        page = Page(html.decode("utf-8"))
        require(page.language == lang and {"html", "head", "title", "body"} <= page.tags
                and not page.unresolved_include, f"expected built {lang} HTML: /{image_name}")
        assets = set()
        for reference in sorted(page.assets):
            url = urlsplit(urljoin(f"https://{HOST}/{name}", reference))
            if url.scheme in ("http", "https") and url.hostname == HOST:
                asset = unquote(url.path).lstrip("/")
                digest = record(f"{WEB_ROOT}/{asset}")
                if asset.endswith((".jpeg", ".webp")):
                    require(Path(asset).stem == digest[:8], f"image name does not match its bytes: /{asset}")
                assets.add(asset)
        if heading:
            tag, text = heading
            require({"header", "main", "h1", "footer"} <= page.tags and text in page.headings[tag],
                    f"expected localized page structure and heading {text!r}: /{image_name}")
            require(any(asset.endswith(".min.css") for asset in assets)
                    and any(asset.endswith((".min.js", ".min.mjs")) for asset in assets),
                    f"expected local minified CSS and JavaScript: /{image_name}")
        if name.endswith("/about.html"):
            require(any(asset.endswith((".jpeg", ".webp")) for asset in assets),
                    f"expected a local fingerprinted image: /{image_name}")
        if name.endswith("/contact/contact.html"):
            require((page.contact_form, page.contact_details) == expected_contact,
                    f"expected {contact_requirement}: /{image_name}")
    return evidence


def native(*command):
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    require(result.returncode == 0,
            f"{command[0]} failed: {result.stderr.strip() or result.stdout.strip() or result.returncode}")


def main():
    parser = argparse.ArgumentParser(description="Verify an offline portfolio static OCI archive.")
    parser.add_argument("archive", type=Path, help="path to static.oci.tar")
    expected = parser.add_mutually_exclusive_group(required=True)
    expected.add_argument("--expected-manifest-digest", help="legacy linux/amd64 manifest digest")
    expected.add_argument("--expected-index-digest", help="amd64 and arm64 image index digest from the build")
    parser.add_argument("--policy", type=Path, required=True, help="containers/image policy for the local copy")
    args = parser.parse_args()
    multi_platform = args.expected_index_digest is not None
    digest = args.expected_index_digest if multi_platform else args.expected_manifest_digest
    kind = "index" if multi_platform else "manifest"
    try:
        require(SHA256.fullmatch(digest), f"expected a sha256: {kind} digest")
        scratch = Path(__file__).resolve().parents[1] / ".cache" / "verify-static-image"
        scratch.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as directory:
            work = Path(directory)
            archive = work / "static.oci.tar"
            # Hash and unpack the same snapshot even if the supplied path changes.
            shutil.copyfile(args.archive, archive)
            with archive.open("rb") as stream:
                archive_hash = sha256(stream)
            descriptors = archive_manifests(archive, digest, multi_platform)
            platforms = {}
            for platform, (descriptor, legacy) in descriptors.items():
                os_name, architecture = platform.split("/")
                image = f"{work / architecture}:static"
                digest_file = work / "manifest-digest"
                native("skopeo", "--tmpdir", directory, "--policy", str(args.policy),
                       "--override-os", os_name, "--override-arch", architecture,
                       "copy", "--quiet", "--preserve-digests", "--digestfile", str(digest_file),
                       "--dest-oci-accept-uncompressed-layers", f"oci-archive:{archive}", "oci:" + image)
                require(digest_file.read_text().strip() == descriptor["digest"],
                        f"{platform} copy selected a different manifest digest")
                bundle = work / f"{architecture}-bundle"
                native("umoci", "unpack", "--rootless", "--image", image, str(bundle))
                platforms[platform] = {"manifest_digest": descriptor["digest"],
                                       "files_sha256": verify_files(bundle / "rootfs", legacy=legacy,
                                                                    multi_platform=multi_platform)}
        evidence = {"archive_sha256": archive_hash}
        if multi_platform:
            evidence.update(index_digest=digest, platforms=platforms)
        else:
            evidence.update(platform=LEGACY_PLATFORM, **platforms[LEGACY_PLATFORM])
        print(json.dumps(evidence, indent=2, sort_keys=True))
        return 0
    except (OSError, ValueError, TypeError, KeyError, AttributeError, EOFError, tarfile.TarError) as error:
        print(f"verify static image: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
