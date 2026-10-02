import { expect, test } from "bun:test";
import { classify } from "./bash-guard";
import { redact } from "./lib";

test("classify", () => {
  expect(classify("aws sts get-caller-identity")).toBe("aws");
  expect(classify("cd x && AWS_PROFILE=p aws s3 ls")).toBe("aws");
  expect(classify("gh pr view 1")).toBe("remote");
  expect(classify("doppler run -- pnpm migrate")).toBe("remote");
  expect(classify("env FOO=1 terraform apply")).toBe("remote");
  expect(classify(`bash -c "kubectl delete pod x"`)).toBe("remote");
  expect(classify("pnpm exec prisma migrate deploy")).toBe("remote");
  expect(classify("psql -h db.prod.example.com -c 'select 1'")).toBe("remote");
  expect(classify("psql -h localhost")).toBe("local");
  expect(classify("curl -X POST https://api.x/y")).toBe("remote");
  expect(classify("curl -s https://api.x/y")).toBe("local");
  expect(classify("ls -la && pnpm test")).toBe("local");
});

test("redact", () => {
  expect(redact("FOO=bar cmd --token abc")).toBe("FOO=<redacted> cmd --token <redacted>");
  expect(redact("psql postgres://u:pw@host/db")).toBe("psql postgres://<redacted>@host/db");
  expect(redact("curl -H 'Authorization: Bearer xyz'")).toBe("curl -H 'Authorization: Bearer <redacted>'");
  expect(redact("echo ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe("echo <redacted>");
  expect(redact("psql -c \"select * from u where email = 'a@b.c'\"")).toBe("psql -c \"select * from u where email = '<redacted>'\"");
  expect(redact("rm -rf ./dist")).toBe("rm -rf ./dist");
});
