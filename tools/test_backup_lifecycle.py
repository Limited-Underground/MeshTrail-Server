"""Exercise exact backup lifecycle source with fake commands, never Docker/services.

This deliberately excludes Linux root/flock/container/backup execution. Python 3
and an installed bash are required. No packages are installed.
"""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / 'deploy/app/backup-database.sh').read_text(encoding='utf-8')
BASH = shutil.which('bash') or r'C:/Program Files/Git/bin/bash.exe'
PREFIX = SOURCE[:SOURCE.index('[[ ${EUID} -eq 0 ]]')]
PREFLIGHT = SOURCE[SOURCE.index('docker compose -f "${COMPOSE_FILE}" ps'):SOURCE.index('\nvolume_name=')]
STOP = SOURCE[SOURCE.index('# The API is the only application writer.'):SOURCE.index('\noperator_note_count=')]
SUCCESS = SOURCE[SOURCE.index("restore_api || fail 'Trail Server API did not recover after backup capture'"):SOURCE.index('if (( schema_version == 2 )); then')]
MOCKS = r'''
docker() {
  case "$*" in
    *' ps --status running --services')
      printf '%s\n' trail-server-db
      [[ "$CASE" == initially_stopped ]] || printf '%s\n' trail-server-api
      return 0;;
    *' stop trail-server-api')
      printf 'stop\n' >> "$TRACE"
      [[ "$CASE" == stop_no_effect ]] || printf 'stopped\n' > "$STATE"
      case "$CASE" in stop_error|stop_no_effect|recovery_error) return 17;; esac
      return 0;;
    *' start trail-server-api')
      printf 'start\n' >> "$TRACE"
      case "$CASE" in recovery_error|cleanup_zero_error) return 19;; esac
      printf 'running\n' > "$STATE"; return 0;;
    *) printf 'UNEXPECTED_DOCKER\n' >&2; return 99;;
  esac
}
curl() { printf 'health\n' >> "$TRACE"; return 0; }
'''

class BackupLifecycle(unittest.TestCase):
    def run_case(self, case, *, old_order=False):
        with tempfile.TemporaryDirectory(prefix='ts-backup-lifecycle-') as directory:
            folder = Path(directory)
            state, trace = folder/'state', folder/'trace'
            state.write_text('stopped\n' if case == 'initially_stopped' else 'running\n')
            trace.write_text('')
            stop = STOP
            if old_order:
                fixed = 'API_STOPPED=\'true\'\ndocker compose -f "${COMPOSE_FILE}" stop trail-server-api >/dev/null'
                old = 'docker compose -f "${COMPOSE_FILE}" stop trail-server-api >/dev/null\nAPI_STOPPED=\'true\''
                self.assertEqual(stop.count(fixed), 1)
                stop = stop.replace(fixed, old)
            tail = SUCCESS if case == 'success' else ('exit 0\n' if case == 'cleanup_zero_error' else 'exit 23\n')
            script = folder/'case.sh'
            script.write_text(PREFIX + '\n' + MOCKS + '\n' + PREFLIGHT + '\n' + stop + '\n' + tail, encoding='utf-8', newline='\n')
            env = dict(os.environ, CASE=case, STATE=state.as_posix(), TRACE=trace.as_posix())
            result = subprocess.run([BASH, script.as_posix()], env=env, capture_output=True, text=True, timeout=15)
            self.assertNotIn('UNEXPECTED_DOCKER', result.stderr)
            return result.returncode, state.read_text().strip(), trace.read_text().splitlines(), result.stderr

    def test_stop_effect_then_failure_is_recovered_and_original_error_retained(self):
        code, state, trace, error = self.run_case('stop_error')
        self.assertEqual((code, state, trace), (17, 'running', ['stop','start','health']))
        self.assertEqual(error, '')

    def test_old_order_demonstrates_defect(self):
        code, state, trace, _ = self.run_case('stop_error', old_order=True)
        self.assertEqual((code, state, trace), (17, 'stopped', ['stop']))
        # The same recovery contract demonstrably fails with the original block.
        self.assertNotEqual((state, trace), ('running', ['stop','start','health']))

    def test_stop_error_without_effect_still_recovers_idempotently(self):
        self.assertEqual(self.run_case('stop_no_effect')[:3], (17,'running',['stop','start','health']))

    def test_capture_failure_recovers(self):
        self.assertEqual(self.run_case('capture_error')[:3], (23,'running',['stop','start','health']))

    def test_recovery_failure_keeps_original_error_and_marks_failure(self):
        code, state, trace, error = self.run_case('recovery_error')
        self.assertEqual((code,state,trace), (17,'stopped',['stop','start']))
        self.assertIn('BACKUP_RECOVERY_FAIL:',error)

    def test_cleanup_failure_cannot_turn_success_into_pass(self):
        code, state, trace, error = self.run_case('cleanup_zero_error')
        self.assertEqual((code,state,trace), (1,'stopped',['stop','start']))
        self.assertIn('BACKUP_RECOVERY_FAIL:',error)

    def test_success_releases_recovery_ownership_without_second_restart(self):
        self.assertEqual(self.run_case('success')[:3], (0,'running',['stop','start','health']))

    def test_initially_stopped_api_is_refused_without_mutation(self):
        code, state, trace, error = self.run_case('initially_stopped')
        self.assertEqual((code,state,trace),(1,'stopped',[]))
        self.assertIn('API container is not running',error)

if __name__ == '__main__':
    unittest.main(verbosity=2)
