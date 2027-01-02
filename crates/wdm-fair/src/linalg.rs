//! Small dense linear algebra, written out so the crate needs no dependencies.
//!
//! The energy balance model works with matrices of order `n_layers + 1`
//! (four for the usual three-layer model), so everything here is the plain
//! textbook algorithm on row-major `&[f64]` slices. Where the Python
//! reference calls a specific SciPy or LAPACK routine, the same algorithm is
//! used and named, because the port is validated against the reference to
//! a relative error of 1e-10 and different algorithms can differ by more
//! than that on ill-conditioned input.

/// `out = a * b` for square row-major matrices of order `n`.
///
/// Each element is accumulated with fused multiply-adds in order of the
/// summation index, `acc = fma(a[i][k], b[k][j], acc)`, starting from zero.
/// That is what the BLAS behind the Python reference does (OpenBLAS `dgemm`
/// with its `SkylakeX` kernel), and matching it makes [`expm`] agree with
/// `scipy.linalg.expm` bit for bit on that platform. A fused multiply-add
/// rounds once instead of twice, so it is also slightly more accurate.
pub fn matmul(a: &[f64], b: &[f64], n: usize, out: &mut [f64]) {
    debug_assert!(a.len() == n * n && b.len() == n * n && out.len() == n * n);
    for i in 0..n {
        for j in 0..n {
            let mut acc = 0.0;
            for k in 0..n {
                acc = a[i * n + k].mul_add(b[k * n + j], acc);
            }
            out[i * n + j] = acc;
        }
    }
}

/// The matrix 1-norm: the largest absolute column sum.
pub fn norm1(a: &[f64], n: usize) -> f64 {
    let mut norm = 0.0;
    for j in 0..n {
        let mut sum = 0.0;
        for i in 0..n {
            sum += a[i * n + j].abs();
        }
        if sum > norm {
            norm = sum;
        }
    }
    norm
}

/// A square matrix was singular to working precision.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Singular;

/// LU factorisation with partial pivoting, in place (LAPACK `dgetf2`).
///
/// On return `a` holds `L` (unit lower, below the diagonal) and `U`, and
/// `piv[k]` is the row swapped with row `k` at step `k`.
pub fn lu_factor(a: &mut [f64], n: usize, piv: &mut [usize]) -> Result<(), Singular> {
    for k in 0..n {
        let mut p = k;
        let mut best = a[k * n + k].abs();
        for i in k + 1..n {
            let v = a[i * n + k].abs();
            if v > best {
                best = v;
                p = i;
            }
        }
        piv[k] = p;
        if best == 0.0 || best.is_nan() {
            return Err(Singular);
        }
        if p != k {
            for j in 0..n {
                a.swap(k * n + j, p * n + j);
            }
        }
        let reciprocal = 1.0 / a[k * n + k];
        for i in k + 1..n {
            a[i * n + k] *= reciprocal;
        }
        for i in k + 1..n {
            let l = a[i * n + k];
            for j in k + 1..n {
                a[i * n + j] -= l * a[k * n + j];
            }
        }
    }
    Ok(())
}

/// Solve `A x = b` for one right-hand side given the output of [`lu_factor`].
pub fn lu_solve(lu: &[f64], piv: &[usize], n: usize, b: &mut [f64]) {
    for (k, &pivot) in piv.iter().enumerate().take(n) {
        b.swap(k, pivot);
    }
    for i in 1..n {
        let mut acc = b[i];
        for j in 0..i {
            acc -= lu[i * n + j] * b[j];
        }
        b[i] = acc;
    }
    for i in (0..n).rev() {
        let mut acc = b[i];
        for j in i + 1..n {
            acc -= lu[i * n + j] * b[j];
        }
        b[i] = acc / lu[i * n + i];
    }
}

/// Solve `x A = b` (that is, `Aᵀ xᵀ = bᵀ`) given the output of [`lu_factor`].
pub fn lu_solve_transposed(lu: &[f64], piv: &[usize], n: usize, b: &mut [f64]) {
    // A = Pᵀ L U, so Aᵀ = Uᵀ Lᵀ P. Solve Uᵀ w = b, Lᵀ z = w, x = Pᵀ z.
    for i in 0..n {
        let mut acc = b[i];
        for j in 0..i {
            acc -= lu[j * n + i] * b[j];
        }
        b[i] = acc / lu[i * n + i];
    }
    for i in (0..n).rev() {
        let mut acc = b[i];
        for j in i + 1..n {
            acc -= lu[j * n + i] * b[j];
        }
        b[i] = acc;
    }
    for k in (0..n).rev() {
        b.swap(k, piv[k]);
    }
}

/// Solve a general square system `A x = b`.
pub fn solve(a: &[f64], n: usize, b: &[f64]) -> Result<Vec<f64>, Singular> {
    let mut lu = a.to_vec();
    let mut piv = vec![0; n];
    lu_factor(&mut lu, n, &mut piv)?;
    let mut x = b.to_vec();
    lu_solve(&lu, &piv, n, &mut x);
    Ok(x)
}

/// Solve a tridiagonal system by Gaussian elimination with partial pivoting.
///
/// This is LAPACK's `dgttrf` followed by `dgttrs`, operation for operation.
/// `sub`, `diag` and `sup` are the sub-, main and super-diagonals of `A`;
/// `b` is overwritten with the solution.
///
/// SciPy's `linalg.solve` detects that the energy balance matrix is
/// tridiagonal and takes this route, so doing the same reproduces the
/// reference's forcing vector exactly.
pub fn solve_tridiagonal(
    sub: &[f64],
    diag: &[f64],
    sup: &[f64],
    b: &mut [f64],
) -> Result<(), Singular> {
    let n = diag.len();
    debug_assert!(n >= 1 && sub.len() == n - 1 && sup.len() == n - 1 && b.len() == n);
    let mut dl = sub.to_vec();
    let mut d = diag.to_vec();
    let mut du = sup.to_vec();
    let mut du2 = vec![0.0; n.saturating_sub(2)];
    let mut swapped = vec![false; n];

    for i in 0..n.saturating_sub(1) {
        if d[i].abs() >= dl[i].abs() {
            // no row interchange
            if d[i] != 0.0 {
                let fact = dl[i] / d[i];
                dl[i] = fact;
                d[i + 1] -= fact * du[i];
            }
        } else {
            // interchange rows i and i + 1
            let fact = d[i] / dl[i];
            d[i] = dl[i];
            dl[i] = fact;
            let temp = du[i];
            du[i] = d[i + 1];
            d[i + 1] = temp - fact * d[i + 1];
            if i + 2 < n {
                du2[i] = du[i + 1];
                du[i + 1] *= -fact;
            }
            swapped[i] = true;
        }
    }
    if d.iter().any(|&v| v == 0.0 || v.is_nan()) {
        return Err(Singular);
    }

    // L x = b
    for i in 0..n.saturating_sub(1) {
        if swapped[i] {
            let temp = b[i] - dl[i] * b[i + 1];
            b[i] = b[i + 1];
            b[i + 1] = temp;
        } else {
            b[i + 1] -= dl[i] * b[i];
        }
    }
    // U x = b
    b[n - 1] /= d[n - 1];
    if n > 1 {
        b[n - 2] = (b[n - 2] - du[n - 2] * b[n - 1]) / d[n - 2];
    }
    for i in (0..n.saturating_sub(2)).rev() {
        b[i] = (b[i] - du[i] * b[i + 1] - du2[i] * b[i + 2]) / d[i];
    }
    Ok(())
}

/// Whether [`expm`] reproduces a slip in SciPy's order-13 Padé evaluation.
///
/// SciPy 1.18 evaluates the numerator polynomial of the order-13 approximant
/// as `U = (M·A⁶ + N)·A + A⁶`; the trailing `A⁶` does not belong there. The
/// term is tiny relative to `U` (about 1e-13) but it is what the reference
/// computes, so [`ExpmVariant::SciPy`] keeps it and [`ExpmVariant::Exact`]
/// drops it. The two differ by roughly 1e-12 in the result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpmVariant {
    /// Bit-for-bit the arithmetic of `scipy.linalg.expm` in SciPy 1.18.
    SciPy,
    /// The Padé approximant as published.
    Exact,
}

/// The matrix exponential `e^A` of a square matrix.
///
/// Scaling and squaring with a Padé approximant of order 3, 5, 7, 9 or 13,
/// choosing the order and the number of squarings from norms of powers of `A`
/// as in Al-Mohy and Higham (2009), *A new scaling and squaring algorithm for
/// the matrix exponential*, SIAM J. Matrix Anal. Appl. 31(3). This follows the
/// implementation behind `scipy.linalg.expm` step by step (for general dense
/// input; SciPy's shortcuts for diagonal and triangular matrices are not
/// needed here), so results agree with SciPy to rounding error in the matrix
/// products.
pub fn expm(a: &[f64], n: usize, variant: ExpmVariant) -> Vec<f64> {
    const THETA: [f64; 5] = [
        0.01495585217958292,
        0.253939833006323,
        0.9504178996162932,
        2.097847961257068,
        4.25,
    ];
    const COEFF: [f64; 5] = [
        1.1191048088221578e-11,
        1.1167770708198077e-06,
        0.4982612431049347,
        656628.625,
        1.2573361865339437e+19,
    ];
    let nn = n * n;
    let mut a1 = a.to_vec();
    let mut a2 = vec![0.0; nn];
    let mut a4 = vec![0.0; nn];
    let mut a6 = vec![0.0; nn];
    let mut a8 = vec![0.0; nn];
    matmul(&a1, &a1, n, &mut a2);
    matmul(&a2, &a2, n, &mut a4);
    matmul(&a4, &a2, n, &mut a6);

    // Exact 1-norms of powers of |A|, by repeatedly applying |A|ᵀ to ones.
    let mut abs_a: Vec<f64> = a.iter().map(|v| v.abs()).collect();
    let mut v = vec![1.0; n];
    let mut w = vec![0.0; n];
    let apply = |abs_a: &[f64], v: &mut Vec<f64>, w: &mut Vec<f64>, times: usize| {
        for _ in 0..times {
            for (i, wi) in w.iter_mut().enumerate() {
                let mut acc = 0.0;
                for (j, vj) in v.iter().enumerate() {
                    acc += abs_a[j * n + i] * vj;
                }
                *wi = acc;
            }
            std::mem::swap(v, w);
        }
    };
    let max = |v: &[f64]| v.iter().fold(0.0_f64, |m, &x| if x > m { x } else { m });
    // ceil(log2(norm_p / norm_a / coeff) / divisor), clamped at zero
    let ell = |norm_p: f64, norm_a: f64, coeff: f64, divisor: f64| -> i32 {
        let lm = ((norm_p / norm_a / coeff).log2() / divisor).ceil();
        if lm.is_finite() && lm > 0.0 {
            lm as i32
        } else {
            0
        }
    };

    apply(&abs_a, &mut v, &mut w, 1);
    let mut norm_a = max(&v);
    let d4 = norm1(&a4, n).powf(0.25);
    let d6 = norm1(&a6, n).powf(1.0 / 6.0);
    let eta0 = d4.max(d6);
    let eta1 = eta0;

    let mut s = 0_i32;
    let m;
    'pick: {
        apply(&abs_a, &mut v, &mut w, 6); // |A|^7
        if eta0 < THETA[0] && ell(max(&v), norm_a, COEFF[0], 6.0) == 0 {
            m = 3;
            break 'pick;
        }
        apply(&abs_a, &mut v, &mut w, 4); // |A|^11
        if eta1 < THETA[1] && ell(max(&v), norm_a, COEFF[1], 10.0) == 0 {
            m = 5;
            break 'pick;
        }
        matmul(&a4, &a4, n, &mut a8);
        let d8 = norm1(&a8, n).powf(0.125);
        let eta2 = d6.max(d8);
        apply(&abs_a, &mut v, &mut w, 4); // |A|^15
        if eta2 < THETA[2] && ell(max(&v), norm_a, COEFF[2], 14.0) == 0 {
            m = 7;
            break 'pick;
        }
        apply(&abs_a, &mut v, &mut w, 4); // |A|^19
        if eta2 < THETA[3] && ell(max(&v), norm_a, COEFF[3], 18.0) == 0 {
            m = 9;
            break 'pick;
        }
        let mut a10 = vec![0.0; nn];
        matmul(&a6, &a4, n, &mut a10);
        let d10 = norm1(&a10, n).powf(0.1);
        let eta3 = d8.max(d10);
        let eta4 = eta2.min(eta3);
        let scale = (eta4 / THETA[4]).log2().ceil();
        s = if scale.is_finite() && scale > 0.0 {
            scale as i32
        } else {
            0
        };
        if s != 0 {
            let two_pow = 2.0_f64.powi(-s);
            for x in abs_a.iter_mut() {
                *x *= two_pow;
            }
            let two_pow = 2.0_f64.powi(-19 * s);
            for x in v.iter_mut() {
                *x *= two_pow;
            }
            norm_a *= 2.0_f64.powi(-s);
        }
        apply(&abs_a, &mut v, &mut w, 8); // |A|^27
        s += ell(max(&v), norm_a, COEFF[4], 26.0);
        m = 13;
        if s != 0 {
            let (s0, s1, s2, s3) = (
                2.0_f64.powi(-s),
                4.0_f64.powi(-s),
                16.0_f64.powi(-s),
                64.0_f64.powi(-s),
            );
            for i in 0..nn {
                a1[i] *= s0;
                a2[i] *= s1;
                a4[i] *= s2;
                a6[i] *= s3;
            }
        }
    }

    // Numerator U (odd powers) and denominator V (even powers) of the Padé
    // approximant r(A) = (V - U)^-1 (V + U).
    let mut u = vec![0.0; nn];
    let mut vv = vec![0.0; nn];
    let mut t = vec![0.0; nn];
    let diagonal = |i: usize| i.is_multiple_of(n + 1);
    match m {
        3 => {
            let b: [f64; 3] = [120.0, 60.0, 12.0];
            matmul(&a2, &a1, n, &mut u);
            for i in 0..nn {
                u[i] = b[1].mul_add(a1[i], u[i]);
                vv[i] = b[2] * a2[i];
                if diagonal(i) {
                    vv[i] += b[0];
                }
            }
        }
        5 => {
            let b = [30240.0, 15120.0, 3360.0, 420.0, 30.0];
            for i in 0..nn {
                t[i] = a4[i] + b[3] * a2[i];
                vv[i] = b[4] * a4[i] + b[2] * a2[i];
                if diagonal(i) {
                    t[i] += b[1];
                    vv[i] += b[0];
                }
            }
            matmul(&t, &a1, n, &mut u);
        }
        7 => {
            let b = [
                17297280.0, 8648640.0, 1995840.0, 277200.0, 25200.0, 1512.0, 56.0,
            ];
            for i in 0..nn {
                t[i] = a6[i] + b[5] * a4[i] + b[3] * a2[i];
                vv[i] = b[6] * a6[i] + b[4] * a4[i] + b[2] * a2[i];
                if diagonal(i) {
                    t[i] += b[1];
                    vv[i] += b[0];
                }
            }
            matmul(&t, &a1, n, &mut u);
        }
        9 => {
            let b = [
                17643225600.0,
                8821612800.0,
                2075673600.0,
                302702400.0,
                30270240.0,
                2162160.0,
                110880.0,
                3960.0,
                90.0,
            ];
            for i in 0..nn {
                t[i] = a8[i] + b[7] * a6[i] + b[5] * a4[i] + b[3] * a2[i];
                vv[i] = b[8] * a8[i] + b[6] * a6[i] + b[4] * a4[i] + b[2] * a2[i];
                if diagonal(i) {
                    t[i] += b[1];
                    vv[i] += b[0];
                }
            }
            matmul(&t, &a1, n, &mut u);
        }
        _ => {
            let b = [
                64764752532480000.0,
                32382376266240000.0,
                7771770303897600.0,
                1187353796428800.0,
                129060195264000.0,
                10559470521600.0,
                670442572800.0,
                33522128640.0,
                1323241920.0,
                40840800.0,
                960960.0,
                16380.0,
                182.0,
            ];
            let mut nmat = vec![0.0; nn]; // b7 A6 + b5 A4 + b3 A2 + b1 I
            let mut q = vec![0.0; nn]; // b12 A6 + b10 A4 + b8 A2
            let mut r = vec![0.0; nn]; // b6 A6 + b4 A4 + b2 A2 + b0 I
            let mut mm = vec![0.0; nn]; // A6 + b11 A4 + b9 A2
            for i in 0..nn {
                let (t1, t2, t3) = (a2[i], a4[i], a6[i]);
                nmat[i] = b[7] * t3 + b[5] * t2 + b[3] * t1;
                q[i] = b[12] * t3 + b[10] * t2 + b[8] * t1;
                r[i] = b[6] * t3 + b[4] * t2 + b[2] * t1;
                mm[i] = t3 + b[11] * t2 + b[9] * t1;
                if diagonal(i) {
                    nmat[i] += b[1];
                    r[i] += b[0];
                }
            }
            // V = Q A6 + R
            matmul(&q, &a6, n, &mut vv);
            for i in 0..nn {
                vv[i] += r[i];
            }
            // U = (M A6 + N) A
            matmul(&mm, &a6, n, &mut t);
            for i in 0..nn {
                t[i] += nmat[i];
            }
            matmul(&t, &a1, n, &mut u);
            if variant == ExpmVariant::SciPy {
                for i in 0..nn {
                    u[i] += a6[i];
                }
            }
        }
    }

    // r(A) = (V − U)⁻¹ (V + U) = I + 2 (V − U)⁻¹ U
    for i in 0..nn {
        vv[i] -= u[i];
    }
    let mut result = vec![0.0; nn];
    if solve_as_reference(&mut vv, &mut u, n).is_err() {
        result.fill(f64::NAN);
        return result;
    }
    for i in 0..n {
        for j in 0..n {
            result[i * n + j] = 2.0 * u[i * n + j] + if i == j { 1.0 } else { 0.0 };
        }
    }
    for _ in 0..s {
        matmul(&result, &result, n, &mut t);
        std::mem::swap(&mut result, &mut t);
    }
    result
}

/// Solve `X A = B` for square row-major `A` and `B`, overwriting `B` with `X`
/// and `A` with its LU factors.
///
/// The steps and their rounding are those of the LAPACK calls SciPy makes,
/// as built against OpenBLAS: `dgetrf` (a column-by-column elimination whose
/// inner products are fused-multiply-add chains, with multiplication by the
/// reciprocal of the pivot) followed by `dgetrs` with `trans = 'T'` on each
/// row of `B`.
fn solve_as_reference(a: &mut [f64], b: &mut [f64], n: usize) -> Result<(), Singular> {
    let at = |i: usize, j: usize| i * n + j;
    let mut piv = vec![0; n];
    for j in 0..n {
        for (i, &pivot) in piv.iter().enumerate().take(j) {
            if pivot != i {
                a.swap(at(i, j), at(pivot, j));
            }
        }
        for i in 1..n {
            let mut dot = 0.0;
            for k in 0..i.min(j) {
                dot = a[at(i, k)].mul_add(a[at(k, j)], dot);
            }
            a[at(i, j)] -= dot;
        }
        let mut p = j;
        for i in j + 1..n {
            if a[at(i, j)].abs() > a[at(p, j)].abs() {
                p = i;
            }
        }
        piv[j] = p;
        let pivot = a[at(p, j)];
        if pivot == 0.0 || pivot.is_nan() {
            return Err(Singular);
        }
        if p != j {
            for k in 0..=j {
                a.swap(at(j, k), at(p, k));
            }
        }
        let reciprocal = 1.0 / pivot;
        for i in j + 1..n {
            a[at(i, j)] *= reciprocal;
        }
    }
    // x A = b is Aᵀ xᵀ = bᵀ. With A = P L U: Uᵀ y = b, then Lᵀ z = y, then x = P z.
    for row in b.chunks_exact_mut(n) {
        for i in 0..n {
            let mut value = row[i];
            for k in 0..i {
                value = (-a[at(k, i)]).mul_add(row[k], value);
            }
            row[i] = value * (1.0 / a[at(i, i)]);
        }
        for i in (0..n).rev() {
            for k in (i + 1..n).rev() {
                row[i] = (-a[at(k, i)]).mul_add(row[k], row[i]);
            }
        }
        for i in (0..n).rev() {
            row.swap(i, piv[i]);
        }
    }
    Ok(())
}

/// Eigenvalues and eigenvectors of a real symmetric matrix (cyclic Jacobi).
///
/// Returns the eigenvalues and a row-major matrix whose *columns* are the
/// matching orthonormal eigenvectors. The eigenvalues are not sorted.
pub fn symmetric_eigen(a: &[f64], n: usize) -> (Vec<f64>, Vec<f64>) {
    let mut a = a.to_vec();
    let mut v = vec![0.0; n * n];
    for i in 0..n {
        v[i * n + i] = 1.0;
    }
    for _sweep in 0..64 {
        let mut off = 0.0;
        for p in 0..n {
            for q in p + 1..n {
                off += a[p * n + q] * a[p * n + q];
            }
        }
        if off == 0.0 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = a[p * n + q];
                if apq == 0.0 {
                    continue;
                }
                let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let (akp, akq) = (a[k * n + p], a[k * n + q]);
                    a[k * n + p] = c * akp - s * akq;
                    a[k * n + q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let (apk, aqk) = (a[p * n + k], a[q * n + k]);
                    a[p * n + k] = c * apk - s * aqk;
                    a[q * n + k] = s * apk + c * aqk;
                }
                for k in 0..n {
                    let (vkp, vkq) = (v[k * n + p], v[k * n + q]);
                    v[k * n + p] = c * vkp - s * vkq;
                    v[k * n + q] = s * vkp + c * vkq;
                }
            }
        }
    }
    ((0..n).map(|i| a[i * n + i]).collect(), v)
}

/// A lower-triangular `L` with `L Lᵀ = A` for a symmetric positive
/// semi-definite `A`.
///
/// Pivots that come out non-positive through rounding are set to zero along
/// with their column, so a covariance matrix that is singular to working
/// precision still factorises.
pub fn cholesky_psd(a: &[f64], n: usize) -> Vec<f64> {
    let mut l = vec![0.0; n * n];
    let scale = (0..n).map(|i| a[i * n + i].abs()).fold(0.0, f64::max);
    for j in 0..n {
        let mut d = a[j * n + j];
        for k in 0..j {
            d -= l[j * n + k] * l[j * n + k];
        }
        if d <= scale * 1e-14 {
            continue; // leave column j at zero
        }
        let d = d.sqrt();
        l[j * n + j] = d;
        for i in j + 1..n {
            let mut acc = a[i * n + j];
            for k in 0..j {
                acc -= l[i * n + k] * l[j * n + k];
            }
            l[i * n + j] = acc / d;
        }
    }
    l
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expm_of_zero_is_identity() {
        let e = expm(&[0.0; 9], 3, ExpmVariant::Exact);
        assert_eq!(e, vec![1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]);
    }

    #[test]
    fn expm_matches_closed_forms() {
        // rotation generator: exp([[0, t], [-t, 0]]) = [[cos t, sin t], [-sin t, cos t]]
        for &t in &[1e-3, 0.3, 2.0, 17.0] {
            let e = expm(&[0.0, t, -t, 0.0], 2, ExpmVariant::Exact);
            let want = [t.cos(), t.sin(), -t.sin(), t.cos()];
            for (got, want) in e.iter().zip(want) {
                assert!((got - want).abs() < 1e-13, "t={t}: {got} vs {want}");
            }
        }
        // diagonal plus nilpotent part: exp([[a, 1], [0, a]]) = e^a [[1, 1], [0, 1]]
        let a = -3.5_f64;
        let e = expm(&[a, 1.0, 0.0, a], 2, ExpmVariant::Exact);
        for (got, want) in e.iter().zip([a.exp(), a.exp(), 0.0, a.exp()]) {
            assert!((got - want).abs() < 1e-15);
        }
    }

    #[test]
    fn solves_agree() {
        let a = [
            -2.0, 0.0, 0.0, 0.0, 0.5, -1.5, 0.7, 0.0, 0.0, 0.2, -0.4, 0.1, 0.0, 0.0, 0.05, -0.05,
        ];
        let b = [1.0, -2.0, 0.5, 3.0];
        let x = solve(&a, 4, &b).unwrap();
        let mut y = b;
        solve_tridiagonal(
            &[0.5, 0.2, 0.05],
            &[-2.0, -1.5, -0.4, -0.05],
            &[0.0, 0.7, 0.1],
            &mut y,
        )
        .unwrap();
        for i in 0..4 {
            assert!((x[i] - y[i]).abs() < 1e-12 * x[i].abs().max(1.0));
            let residual: f64 = (0..4).map(|j| a[i * 4 + j] * x[j]).sum::<f64>() - b[i];
            assert!(residual.abs() < 1e-12);
        }
        // x A = b
        let mut lu = a.to_vec();
        let mut piv = [0; 4];
        lu_factor(&mut lu, 4, &mut piv).unwrap();
        let mut z = b;
        lu_solve_transposed(&lu, &piv, 4, &mut z);
        for j in 0..4 {
            let residual: f64 = (0..4).map(|i| z[i] * a[i * 4 + j]).sum::<f64>() - b[j];
            assert!(residual.abs() < 1e-12);
        }
    }

    #[test]
    fn tridiagonal_pivots() {
        // needs a row interchange at the first step
        let mut b = [1.0, 2.0, 3.0];
        solve_tridiagonal(&[4.0, 1.0], &[1e-3, 2.0, 3.0], &[1.0, 5.0], &mut b).unwrap();
        let a = [1e-3, 1.0, 0.0, 4.0, 2.0, 5.0, 0.0, 1.0, 3.0];
        let want = solve(&a, 3, &[1.0, 2.0, 3.0]).unwrap();
        for i in 0..3 {
            assert!((b[i] - want[i]).abs() < 1e-13);
        }
    }

    #[test]
    fn jacobi_diagonalises() {
        let a = [4.0, 1.0, 0.5, 1.0, 3.0, 0.2, 0.5, 0.2, 1.0];
        let (values, vectors) = symmetric_eigen(&a, 3);
        for k in 0..3 {
            for i in 0..3 {
                let av: f64 = (0..3).map(|j| a[i * 3 + j] * vectors[j * 3 + k]).sum();
                assert!((av - values[k] * vectors[i * 3 + k]).abs() < 1e-14);
            }
        }
    }

    #[test]
    fn cholesky_handles_rank_deficiency() {
        let a = [4.0, 2.0, 2.0, 1.0];
        let l = cholesky_psd(&a, 2);
        assert_eq!(l, vec![2.0, 0.0, 1.0, 0.0]);
    }
}
