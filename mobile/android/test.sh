#!/usr/bin/env bash
# Run the Android-independent Java tests with just a JDK.
set -euo pipefail
cd "$(dirname "$0")"
classes=$(mktemp -d)
trap 'rm -rf "$classes"' EXIT

for tests in */src/test/java; do
    module=${tests%%/*}
    find "$tests" -name '*Test.java' | while IFS= read -r file; do
        javac --release 17 -d "$classes" -sourcepath "$module/src/main/java" "$file"
        name=${file#"$tests/"}
        name=${name%.java}
        java -cp "$classes" "${name//\//.}"
        echo "Passed $module/${name##*/}"
    done
done
