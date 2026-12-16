pipeline {
  agent { label 'local-docker' }
  options {
    timestamps()
    disableConcurrentBuilds()
    skipDefaultCheckout(true)
    timeout(time: 60, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
  }
  triggers { githubPush() }
  environment {
    DEPLOY_ENV_SOURCE = '/var/lib/jenkins/secrets/pcp-deploy.env'
    DEPLOY_ENV = '.env.deploy'
    BACKUP_DIR = '/home/motuariki/Documents/DockerVolumes/backups/personal-context-protocol'
    COMPOSE_PROJECT_NAME = 'personal-context-protocol'
    COMPOSE_PARALLEL_LIMIT = '1'
    BUILDX_BUILDER = 'pcp-jenkins'
    NO_PROXY = 'localhost,127.0.0.1,::1'
    no_proxy = 'localhost,127.0.0.1,::1'
  }
  stages {
    stage('Checkout GitHub main') {
      steps {
        deleteDir()
        script {
          if (!isUnix()) { error('ContextShare builds require the Linux Jenkins worker.') }
          def revision = checkout scm
          env.GIT_COMMIT = revision.GIT_COMMIT
          echo "SCM revision ${env.GIT_COMMIT}, GitHub push causes: ${currentBuild.getBuildCauses('com.cloudbees.jenkins.GitHubPushCause').size()}"
          // The tip commit can request full CI without touching the running stack.
          env.TEST_ONLY = sh(script: 'git show -s --format="%(trailers:key=PCP-Test-Only,valueonly)" HEAD', returnStdout: true).trim().equalsIgnoreCase('true') ? 'true' : 'false'
        }
      }
    }
    stage('Prepare private environment') {
      when { expression { env.TEST_ONLY == 'false' } }
      steps { sh 'python3 deploy/jenkins/prepare_env.py "$DEPLOY_ENV_SOURCE" "$WORKSPACE/$DEPLOY_ENV"' }
    }
    stage('Build, typecheck and test') {
      steps { sh 'bash deploy/jenkins/build_test.sh "$WORKSPACE/$DEPLOY_ENV"' }
    }
    stage('Documentation checks') {
      steps {
        sh '''timeout 8m docker run --rm --cpus=2 --memory=1g -v "$PWD/docs:/source:ro" -v "$PWD/VERSION:/tmp/VERSION:ro" python:3.12-slim \
          sh -ec 'cp -R /source /tmp/docs && cd /tmp/docs && pip install -q --disable-pip-version-check -r requirements.txt && sphinx-build -q -W --keep-going -b html . /tmp/html' '''
      }
    }
    stage('Database tests') {
      steps {
        sh 'timeout 15m bash deploy/jenkins/db_test.sh'
        sh 'python3 deploy/jenkins/verify_reports.py'
      }
    }
    stage('Protocol, plugin tests and package verification') {
      steps {
        sh 'timeout 10m bash deploy/jenkins/adapters_test.sh'
        sh 'timeout 5m bash deploy/jenkins/test_package.sh'
        sh 'timeout 5m bash deploy/jenkins/test_codex_install.sh'
      }
    }
    stage('Restore, Approval and full app workflows') {
      steps { sh 'timeout 15m bash deploy/jenkins/approval_test.sh' }
    }
    stage('Deploy guard tests') {
      steps {
        sh 'timeout 2m python3 deploy/jenkins/test_release_head.py'
        sh 'timeout 5m bash deploy/jenkins/test_check_storage.sh'
      }
    }
    stage('Database backup') {
      when { expression { env.TEST_ONLY == 'false' } }
      steps {
        sh 'timeout 1m bash deploy/jenkins/check_release_head.sh'
        sh 'timeout 10m bash deploy/jenkins/backup_database.sh "$BACKUP_DIR"'
      }
    }
    stage('Deploy full stack') {
      when { expression { env.TEST_ONLY == 'false' } }
      steps {
        sh 'timeout 1m bash deploy/jenkins/check_release_head.sh'
        sh 'bash deploy/jenkins/deploy.sh "$WORKSPACE/$DEPLOY_ENV"'
      }
    }
    stage('Sync channel plugins') {
      when { expression { env.TEST_ONLY == 'false' } }
      // Each step is a no-op unless the plugin changed; on change it backs up,
      // installs, restarts and verifies health and channels, else restores.
      steps {
        sh 'timeout 10m bash deploy/plugins/sync_openclaw_pcp.sh'
        sh 'timeout 10m bash deploy/plugins/sync_astrbot_relay.sh'
      }
    }
  }
  post {
    always {
      sh 'rm -f "$WORKSPACE/$DEPLOY_ENV"'
      script {
        if (env.TEST_ONLY == 'true' && fileExists('VERSION')) {
          sh 'bash deploy/jenkins/clean_test_images.sh'
        }
      }
      junit testResults: 'reports/*.xml', allowEmptyResults: true
    }
    success {
      archiveArtifacts artifacts: 'reports/codex/pcp-codex-v*.tar.gz,reports/codex/SHA256SUMS', fingerprint: true
      script {
        echo(env.TEST_ONLY == 'true' ? 'CI verified; backup, deployment and plugin sync skipped.' : 'Deployment verified: remote source tests and deployment checks passed.')
      }
    }
    failure { echo 'Deployment incomplete: PCP.Jenkins/pipeline — required stage failed; inspect the retained build log before retrying.' }
  }
}
