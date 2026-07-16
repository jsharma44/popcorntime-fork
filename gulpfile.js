'use strict';

/********
 * setup *
 ********/
const defaultNwVersion = '0.113.0',
  availablePlatforms = ['linux-ia32', 'linux-x64', 'win-ia32', 'win-x64', 'osx-x64', 'osx-arm64'],
  releasesDir = 'build',
  nwFlavor = 'sdk';

/***************
 * dependencies *
 ***************/
const gulp = require('gulp'),
  glp = require('gulp-load-plugins')(),
  del = require('del'),
  gulpRename = require('gulp-rename'),
  yargs = require('yargs'),
  nib = require('nib'),
  git = require('git-describe'),
  zip = require('gulp-zip'),
  fs = require('fs'),
  path = require('path'),
  exec = require('child_process').exec,
  spawn = require('child_process').spawn,
  pkJson = require('./package.json');

const nwVersion = yargs.argv.nwVersion || defaultNwVersion;

/***********
 *  custom  *
 ***********/

// map from legacy platform names to new { platform, arch } objects
const platformMap = {
  'linux-ia32': { platform: 'linux', arch: 'ia32' },
  'linux-x64':  { platform: 'linux', arch: 'x64' },
  'win-ia32':   { platform: 'win',   arch: 'ia32' },
  'win-x64':    { platform: 'win',   arch: 'x64' },
  'osx-x64':    { platform: 'osx',   arch: 'x64' },
  'osx-arm64':  { platform: 'osx',   arch: 'arm64' },
};

// legacy name mapping for backwards compat with CLI --platforms=osx64
const legacyNameMap = {
  'linux32': 'linux-ia32',
  'linux64': 'linux-x64',
  'win32':   'win-ia32',
  'win64':   'win-x64',
  'osx64':   'osx-x64',
  'osx-arm64': 'osx-arm64',
};

// detect current platform+arch
const detectCurrentPlatform = () => {
  const platform = process.platform === 'darwin' ? 'osx'
    : process.platform === 'win32' ? 'win'
    : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64'
    : process.arch === 'ia32' ? 'ia32'
    : 'x64';
  return platform + '-' + arch;
};

// returns an array of platform strings that should be built
const parsePlatforms = () => {
  const rawPlatforms = (yargs.argv.platforms || detectCurrentPlatform()).split(',');

  if (rawPlatforms[0] === 'all') {
    return availablePlatforms;
  }

  const validPlatforms = [];

  for (const raw of rawPlatforms) {
    const trimmed = raw.trim();
    // support both legacy names (osx64) and new names (osx-x64)
    const mapped = legacyNameMap[trimmed] || trimmed;
    if (availablePlatforms.indexOf(mapped) !== -1) {
      validPlatforms.push(mapped);
    }
  }

  // remove duplicates
  return [...new Set(validPlatforms)];
};

// returns an array of paths with the node_modules to include in builds
const parseReqDeps = () => {
  return new Promise((resolve, reject) => {
    exec(
      'npm ls --prod --json --depth=0',
      {maxBuffer: 1024 * 1024},
      (error, stdout, stderr) => {
        let depNames = [];
        try {
          const npmList = JSON.parse(stdout);
          if (npmList.dependencies) {
            depNames = Object.keys(npmList.dependencies);
          }
        } catch (e) {
          // fallback: read from package.json
          console.log('npm ls failed, reading deps from package.json');
          depNames = Object.keys(pkJson.dependencies || {});
        }

        // format for nw-builder
        const result = depNames.map((name) => {
          return './node_modules/' + name + '/**';
        });

        // not know why it not add
        result.push('./node_modules/cheerio/**');

        // return
        resolve(result);
      }
    );
  });
};

const curVersion = () => {
    if (fs.existsSync('./git.json')) {
        const gitData = require('./git.json');
        return gitData.semver;
    } else {
        return pkJson.version;
    }
};

const nwSuffix = () => {
    if (nwVersion === defaultNwVersion) {
        return '';
    }
    return '-' + nwVersion;
};

const waitProcess = function(process) {
    return new Promise((resolve, reject) => {
        // display log only on failed build
        const logs = [];
        process.stdout.on('data', (buf) => {
            logs.push(buf.toString());
        });
        process.stderr.on('data', (buf) => {
            logs.push(buf.toString());
        });

        process.on('close', (exitCode) => {
            if (!exitCode) {
                resolve();
            } else {
                if (logs.length) {
                    console.log(logs.join('\n'));
                }
                reject();
            }
        });

        process.on('error', (error) => {
            console.log(error);
            reject();
        });
    });
};

// console.log for thenable promises
const log = () => {
  console.log.apply(console, arguments);
};

// del wrapper for `clean` tasks
const deleteAndLog = (path, what) => () =>
  del(path).then((paths) => {
    paths.length
      ? console.log('Deleted', what, ':\n', paths.join('\n'))
      : console.log('Nothing to delete');
  });

const renameFile = (dir, src, dest) => {
    return new Promise((resolve, reject) => {
        return gulp
            .src(path.join(dir, src))
            .pipe(gulpRename(dest))
            .pipe(gulp.dest(dir))
            .on('end', () => resolve());
    }).then(() => del(path.join(dir, src)));
};

// resolve the build output path for a given platform
const buildOutputPath = (platformStr) => {
    return path.join(releasesDir, pkJson.name, platformStr);
};

/*************
 * gulp tasks *
 *************/
// start app in development
// default is help, because we can!
gulp.task('default', (done) => {
  console.log(
    [
      '\nBasic usage:',
      ' gulp run\tStart the application in dev mode',
      ' gulp build\tBuild the application',
      ' gulp dist\tCreate a redistribuable package',
      '\nAvailable options:',
      ' --platforms=<platform>',
      '\tArguments: ' + availablePlatforms + ',all',
      '\tLegacy names also supported: osx64,win64,linux64,etc.',
      '\tExample 1:   `gulp dist --platforms=all`',
      '\tExample 2:   `gulp dist --platforms=win-x64,linux-x64`',
      '\tExample 3:   `gulp dist --platforms=osx-arm64` (Apple Silicon)',
      '\nUse `gulp --tasks` to show the task dependency tree of gulpfile.js\n'
    ].join('\n')
  );
  done();
});

gulp.task('run', async () => {
  const nwbuild = (await import('nw-builder')).default;
  const currentPlatform = detectCurrentPlatform();
  const { platform, arch } = platformMap[currentPlatform];

  console.log('Running NW.js for %s/%s in dev mode', platform, arch);

  await nwbuild({
    mode: 'run',
    version: nwVersion,
    flavor: nwFlavor,
    platform: platform,
    arch: arch,
    srcDir: '.',
    glob: false,
    argv: ['--development'],
  });
});

// check entire sources for potential coding issues (tweak in .jshintrc)
gulp.task('jshint', () => {
  return gulp
    .src([
      'gulpfile.js',
      'src/app/lib/*.js',
      'src/app/lib/**/*.js',
      'src/app/vendor/videojshooks.js',
      'src/app/vendor/videojsplugins.js',
      'src/app/*.js'
    ])
    .pipe(glp.jshint('.jshintrc'))
    .pipe(glp.jshint.reporter('jshint-stylish'))
    .pipe(glp.jshint.reporter('fail'));
});

// zip compress all
gulp.task('compresszip', () => {
  const platforms = parsePlatforms();
  return Promise.all(
    platforms.map((platformStr) => {
      return new Promise((resolve, reject) => {
        console.log('Packaging zip for: %s', platformStr);
        var sources = buildOutputPath(platformStr);
        if (platformStr.indexOf('osx') !== -1) {
          sources = path.join(sources, '/**.app');
        }
        return gulp
          .src(sources + '/**')
          .pipe(
            zip(pkJson.name + '-' + curVersion() + '-' + platformStr + nwSuffix() + '.zip')
          )
          .pipe(gulp.dest(releasesDir))
          .on('end', () => {
            console.log(
              '%s zip packaged in %s',
              platformStr,
              path.join(process.cwd(), releasesDir)
            );
            resolve();
          });
      });
    })
  ).catch(log);
});

// beautify entire code (tweak in .jsbeautifyrc)
gulp.task('jsbeautifier', () => {
  return gulp
    .src(
      [
        'src/app/lib/*.js',
        'src/app/lib/**/*.js',
        'src/app/*.js',
        'src/app/vendor/videojshooks.js',
        'src/app/vendor/videojsplugins.js',
        '*.js',
        '*.json'
      ],
      {
        base: './'
      }
    )
    .pipe(
      glp.jsbeautifier({
        config: '.jsbeautifyrc'
      })
    )
    .pipe(glp.jsbeautifier.reporter())
    .pipe(gulp.dest('./'));
});

// clean build files (nwjs)
gulp.task(
  'clean:build',
  deleteAndLog([path.join(releasesDir, pkJson.name)], 'build files')
);

// clean dist files (dist)
gulp.task(
  'clean:dist',
  deleteAndLog([path.join(releasesDir, '*.*')], 'distribuables')
);

// clean compiled css
gulp.task('clean:css', deleteAndLog(['src/app/themes'], 'css files'));

//TODO:
//setexecutable?
//bower_clean

//TODO: test and tweak
/*gulp.task('codesign', () => {
    exec('sh dist/mac/codesign.sh || echo "Codesign failed, likely caused by not being run on mac, continuing"', (error, stdout, stderr) => {
        console.log(stdout);
    });
});
*/
gulp.task('mac-pkg', () => {
  const platforms = parsePlatforms();
  return Promise.all(
    platforms.map((platformStr) => {
      // mac-pkg only for osx platforms
      if (platformStr.indexOf('osx') === -1) {
        return null;
      }
      if (detectCurrentPlatform().indexOf('osx') === -1) {
        console.log('Packaging pkg is only possible on macOS');
        return null;
      }

      return new Promise((resolve, reject) => {
        console.log('Packaging pkg for: %s', platformStr);

        const child = spawn('bash', ['dist/mac/pkg-maker.sh', platformStr]);

        waitProcess(child).then(() => {
            console.log('%s pkg packaged in', platformStr, path.join(process.cwd(), releasesDir));
            return renameFile(
                path.join(process.cwd(), releasesDir),
                pkJson.name + '-' + pkJson.version + '.pkg',
                pkJson.name + '-' + curVersion() + '-' + platformStr + nwSuffix() + '.pkg'
            ).then(() => resolve());
        }).catch(() => {
            console.log('%s failed to package pkg', platformStr);
            reject();
        });
      });
    })
  ).catch(log);
});

// clean for dist
gulp.task('cleanForDist', (done) => {
  del([path.join(releasesDir, pkJson.name)]).then((paths) => {
    paths.length
      ? console.log('Deleted: \n', paths.join('\n'))
      : console.log('Nothing to delete');
    done();
  });
});

// download and compile nwjs
gulp.task('nwjs', async () => {
  const nwbuild = (await import('nw-builder')).default;
  const platforms = parsePlatforms();

  const requiredDeps = await parseReqDeps();

  // build source file list
  let srcFiles = [
    './src/**',
    '!./src/app/styl/**',
    './package.json',
    './README.md',
    './CHANGELOG.md',
    './LICENSE.txt',
    './git.json'
  ];
  // add node_modules
  srcFiles = srcFiles.concat(requiredDeps);
  // remove junk files
  srcFiles = srcFiles.concat([
    '!./node_modules/**/*.bin',
    '!./node_modules/**/*.c',
    '!./node_modules/**/*.h',
    '!./node_modules/**/Makefile',
    '!./node_modules/**/*.h',
    '!./**/test*/**',
    '!./**/doc*/**',
    '!./**/example*/**',
    '!./**/demo*/**',
    '!./*/bin/**',
    '!./**/.*/**'
  ]);

  // Copy required files to a temp source directory to avoid packaging build/cache/.git
  const os = require('os');
  const tmpSrcDir = path.join(os.tmpdir(), 'popcorn-nw-src');
  console.log('Copying app files to temporary source directory: %s', tmpSrcDir);
  await del([tmpSrcDir], { force: true });
  await new Promise((resolve, reject) => {
    gulp.src(srcFiles, { base: '.' })
      .pipe(gulp.dest(tmpSrcDir))
      .on('end', resolve)
      .on('error', reject);
  });

  // build for each platform/arch combination
  for (const platformStr of platforms) {
    const { platform, arch } = platformMap[platformStr];
    console.log('Building NW.js for %s/%s (NW.js %s)', platform, arch, nwVersion);

    const tmpOutDir = path.join(os.tmpdir(), 'popcorn-nw-build', platformStr);
    const finalOutDir = path.resolve(releasesDir, pkJson.name, platformStr);

    // clean tmp dir if it exists
    await del([tmpOutDir], { force: true });

    const buildOptions = {
      mode: 'build',
      version: nwVersion,
      flavor: nwFlavor,
      platform: platform,
      arch: arch,
      outDir: tmpOutDir,
      srcDir: tmpSrcDir,
      glob: false,
    };

    // add macOS-specific options
    if (platform === 'osx') {
      buildOptions.app = {
        name: pkJson.name,
        icon: './src/app/images/butter.icns',
        LSApplicationCategoryType: 'public.app-category.entertainment',
        CFBundleIdentifier: 'app.popcorntime',
        CFBundleName: pkJson.name,
        CFBundleDisplayName: 'Popcorn Time',
        CFBundleSpokenName: 'Popcorn Time',
        CFBundleVersion: pkJson.version,
        CFBundleShortVersionString: pkJson.version,
        NSHumanReadableCopyright: 'Copyright © Popcorn Time. Licensed under GPL-3.0.',
        NSLocalNetworkUsageDescription: 'Popcorn Time needs access to the local network for streaming and casting.',
      };
    }

    await nwbuild(buildOptions);

    // move from temp to final output directory
    console.log('Moving build output to %s', finalOutDir);
    const mkdirp = require('mkdirp');
    await mkdirp(path.dirname(finalOutDir));
    await del([finalOutDir], { force: true });
    fs.renameSync(tmpOutDir, finalOutDir);

    console.log('Built %s/%s successfully', platform, arch);
  }

  // clean temp source directory
  await del([tmpSrcDir], { force: true });

  // copy libatomic for linux builds
  await Promise.all(
    platforms.map((platformStr) => {
      if (platformStr.indexOf('linux') === -1) {
        return null;
      }
      const child = spawn('bash', [
        'dist/linux/copy-libatomic.sh',
        releasesDir,
        pkJson.name,
        platformStr
      ]);
      return waitProcess(child);
    })
  );
});

// create git.json (used in 'About')
gulp.task('injectgit', () => {
  return git.gitDescribe()
    .then(
      (gitInfo) =>
        new Promise((resolve, reject) => {
          fs.writeFile(
            'git.json',
            JSON.stringify({
              commit: gitInfo.hash.substr(1),
              semver: gitInfo.semverString.includes(pkJson.version) ? gitInfo.semverString : gitInfo.semverString + '-' + pkJson.version.split('-').slice(1).join('-'),
            }),
            (error) => {
              return error ? reject(error) : resolve(gitInfo);
            }
          );
        })
    )
    .then((gitInfo) => {
      console.log('Hash:', gitInfo.hash.substr(1));
      console.log('Raw:', gitInfo.raw);
    })
    .catch((error) => {
      console.log(error);
      console.log('Injectgit task failed');
    });
});

// compile styl files
gulp.task('css', () => {
  const sources = 'src/app/styl/*.styl',
    dest = 'src/app/themes/';

  return gulp
    .src(sources)
    .pipe(
      glp.stylus({
        use: nib()
      })
    )
    .pipe(gulp.dest(dest))
    .on('end', () => {
      console.log(
        'Stylus files compiled in %s',
        path.join(process.cwd(), dest)
      );
    });
});

// compile nsis installer
gulp.task('nsis', () => {
  const platforms = parsePlatforms();
  return Promise.all(
    platforms.map((platformStr) => {
      // nsis is for win only
      if (platformStr.indexOf('win') === -1) {
        console.log('No `nsis` task for', platformStr);
        return null;
      }

      return new Promise((resolve, reject) => {
        console.log('Packaging nsis for: %s', platformStr);

        const child = platformStr === 'win-ia32' ? spawn('makensis.exe', ['./dist/windows/installer_makensis32.nsi', '-DOUTDIR=' + path.join(process.cwd(), releasesDir)]) : spawn('makensis', ['./dist/windows/installer_makensis64.nsi', '-DOUTDIR=' + path.join(process.cwd(), releasesDir)]);

        waitProcess(child).then(() => {
          console.log('%s nsis packaged in', platformStr, path.join(process.cwd(), releasesDir));
          if (pkJson.version === curVersion() && !nwSuffix()) {
            resolve();
            return;
          }
          // map new platform names to legacy names for installer filenames
          const legacyName = platformStr === 'win-ia32' ? 'win32' : 'win64';
          return renameFile(
            path.join(process.cwd(), releasesDir),
            pkJson.name + '-' + pkJson.version + '-' + legacyName + '-Setup.exe',
            pkJson.name + '-' + curVersion() + '-' + platformStr + nwSuffix() + '-Setup.exe'
          ).then(() => resolve());
        }).catch(() => {
          console.log('%s failed to package nsis', platformStr);
          reject();
        });
      });
    })
  ).catch(log);
});

// compile debian packages
// TODO: https://www.npmjs.com/package/nobin-debian-installer
gulp.task('deb', () => {
  const platforms = parsePlatforms();
  return Promise.all(
    platforms.map((platformStr) => {
      // deb is for linux only
      if (platformStr.indexOf('linux') === -1) {
        console.log('No `deb` task for:', platformStr);
        return null;
      }
      if (detectCurrentPlatform().indexOf('linux') === -1) {
        console.log('Packaging deb is only possible on linux');
        return null;
      }

      return new Promise((resolve, reject) => {
        console.log('Packaging deb for: %s', platformStr);

        const child = spawn('bash', [
          'dist/linux/deb-maker.sh',
          nwVersion,
          platformStr,
          pkJson.name,
          curVersion(),
          releasesDir
        ]);

        waitProcess(child).then(() => {
            console.log('%s deb packaged in', platformStr, path.join(process.cwd(), releasesDir));
            if (!nwSuffix()) {
                resolve();
                return;
            }
            const suffix = platformStr === 'linux-x64' ? 'amd64' : 'i386';
            return renameFile(
                path.join(process.cwd(), releasesDir),
                pkJson.name + '-' + curVersion() + '-' + suffix + '.deb',
                pkJson.name + '-' + curVersion() + '-' + suffix + nwSuffix() + '.deb'
            ).then(() => resolve());
        }).catch(() => {
            console.log('%s failed to package deb', platformStr);
            reject();
        });
      });
    })
  ).catch(log);
});

// prevent commiting if conditions aren't met and force beautify (bypass with `git commit -n`)
gulp.task(
  'pre-commit',
  gulp.series('jshint', function(done) {
    // default task code here
    done();
  })
);

// build app from sources
gulp.task(
  'build',
  gulp.series('injectgit', 'css', 'nwjs', function(done) {
    // default task code here
    done();
  })
);

// create redistribuable packages
gulp.task(
  'dist',
  gulp.series(
    'build',
    'compresszip',
    'deb',
   // 'mac-pkg',
    'nsis',
    'cleanForDist',
    function(done) {
      // default task code here
      done();
    }
  )
);

// clean gulp-created files
gulp.task(
  'clean',
  gulp.series('clean:dist', 'clean:build', 'clean:css', function(done) {
    // default task code here
    done();
  })
);
// travis tests
gulp.task(
  'test',
  gulp.series('jshint', 'injectgit', 'css', function(done) {
    // default task code here
    done();
  })
);
